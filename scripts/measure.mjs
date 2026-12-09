#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  alive,
  cpuOver,
  createHarness,
  distribution,
  freePort,
  machine,
  mib,
  now,
  processSample,
  round,
  sleep,
} from "./harness.mjs";

const { values: options } = parseArgs({
  options: {
    sessions: { type: "string", default: "10" },
    cycles: { type: "string", default: "50" },
    samples: { type: "string", default: "200" },
    "flood-mb": { type: "string", default: "32" },
    "idle-seconds": { type: "string", default: "10" },
    "burst-lines": { type: "string", default: "100000" },
    repeats: { type: "string", default: "5" },
    "git-load": { type: "boolean", default: false },
    out: { type: "string" },
  },
});
const SESSIONS = Number(options.sessions);
const CYCLES = Number(options.cycles);
const SAMPLES = Number(options.samples);
const FLOOD_BYTES = Number(options["flood-mb"]) * 1024 * 1024;
const IDLE_MS = Number(options["idle-seconds"]) * 1000;
const BURST_LINES = Number(options["burst-lines"]);
const BURST_LINE_BYTES = "burst 0000000 the quick brown fox jumps over the lazy dog\r\n".length;
const REPEATS = Number(options.repeats);

const { fixture, cli, daemonInfo, api, browserToken, gitRepository, cleanup } =
  createHarness("agent-bridge-measure-");

class TerminalClient {
  constructor(sessionId, token) {
    const { port } = daemonInfo();
    this.text = "";
    this.bytes = 0;
    this.offset = 0;
    this.snapshots = 0;
    this.waiters = [];
    this.openedAt = null;
    this.snapshotAt = null;
    this.snapshotBytes = 0;
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, [
      "agent-bridge.v1",
      `auth.${token}`,
    ]);
    this.socket.binaryType = "arraybuffer";
    this.decoder = new TextDecoder();
    this.opened = new Promise((done, fail) => {
      this.socket.onopen = () => {
        this.openedAt = now();
        done();
      };
      this.socket.onerror = () => fail(new Error("terminal socket failed"));
    });
    let snapshotReceived;
    this.snapshot = new Promise((done) => (snapshotReceived = done));
    // Like the web interface, a client speaks at least every 10 s so the daemon keeps it attached.
    this.heartbeat = setInterval(() => {
      if (this.socket.readyState === WebSocket.OPEN) this.socket.send('{"type":"ping"}');
    }, 10_000);
    this.socket.onmessage = (event) => {
      if (typeof event.data === "string") return;
      const frame = new Uint8Array(event.data);
      const offset = frame[0] === 1 ? 9 : frame[0] === 2 ? 13 : frame.length;
      const payload = frame.subarray(offset);
      const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
      if (frame[0] === 1) this.offset = Number(view.getBigUint64(1)) + payload.length;
      if (frame[0] === 2) {
        this.offset = Number(view.getBigUint64(1));
        this.snapshots += 1;
      }
      if (frame[0] === 2 && this.snapshotAt === null) {
        this.snapshotAt = now();
        this.snapshotBytes = payload.length;
        snapshotReceived();
      }
      this.bytes += payload.length;
      const text = this.text + this.decoder.decode(payload, { stream: true });
      this.waiters = this.waiters.filter(({ test, done }) => {
        if (!test(text)) return true;
        done();
        return false;
      });
      this.text = text.slice(-16384);
    };
  }

  waitFor(needle, timeout = 30_000) {
    return this.until(needle, (text) => text.includes(needle), timeout);
  }

  reach(offset, timeout) {
    return this.until(`offset ${offset}`, () => this.offset >= offset, timeout);
  }

  until(what, test, timeout = 30_000) {
    if (test(this.text)) return Promise.resolve();
    return new Promise((done, fail) => {
      const timer = setTimeout(
        () =>
          fail(
            new Error(
              `timed out waiting for ${what} at offset ${this.offset} after ${this.snapshots} snapshots`,
            ),
          ),
        timeout,
      );
      this.waiters.push({
        test,
        done: () => {
          clearTimeout(timer);
          done();
        },
      });
    });
  }

  send(text) {
    this.socket.send(new TextEncoder().encode(text));
  }

  close() {
    clearInterval(this.heartbeat);
    this.socket.close();
  }
}

function stalledClient(sessionId, token) {
  const { port } = daemonInfo();
  return new Promise((opened, fail) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("error", fail);
    socket.once("connect", () =>
      socket.write(
        [
          `GET /ws/v1/sessions/${sessionId} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
          "Sec-WebSocket-Version: 13",
          `Sec-WebSocket-Protocol: agent-bridge.v1, auth.${token}`,
          "",
          "",
        ].join("\r\n"),
      ),
    );
    socket.once("data", (chunk) => {
      socket.pause();
      if (chunk.toString("latin1").startsWith("HTTP/1.1 101")) opened(socket);
      else fail(new Error("the stalled client was refused"));
    });
  });
}

async function burstSession(project, token, { stalled = false, lateAfter = 0 } = {}) {
  const session = await api("POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: "burst",
    cols: 120,
    rows: 32,
  });
  const reader = new TerminalClient(session.id, token);
  await reader.opened;
  await reader.waitFor("burst WAITING");
  const origin = reader.offset;
  const blocker = stalled ? await stalledClient(session.id, token) : null;
  const started = now();
  reader.send("\r");
  let late = null;
  let lateAttached = 0;
  if (lateAfter > 0) {
    await reader.reach(origin + lateAfter * BURST_LINE_BYTES, 120_000);
    lateAttached = now();
    late = new TerminalClient(session.id, token);
  }
  const [readerDone, lateDone] = await Promise.all([
    reader.waitFor("burst DONE", 300_000).then(now),
    late ? late.waitFor("burst DONE", 300_000).then(now) : null,
  ]);
  reader.close();
  late?.close();
  blocker?.destroy();
  await api("POST", `/api/v1/sessions/${session.id}/stop`);
  await api("DELETE", `/api/v1/sessions/${session.id}`);
  return {
    burstMs: round(readerDone - started, 1),
    restoreMs: late ? round(lateDone - lateAttached, 1) : null,
    lagMs: late ? round(lateDone - readerDone, 1) : null,
    resyncs: reader.snapshots - 1,
  };
}

function startGitLoad(repository, token) {
  const { port } = daemonInfo();
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("./git-load.mjs", import.meta.url)),
      repository,
      "--port",
      String(port),
      "--token",
      token,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const exited = new Promise((done) => child.on("exit", (code) => done(code)));
  return new Promise((ready, fail) => {
    const check = setInterval(() => {
      if (output.includes("READY")) {
        clearInterval(check);
        ready({
          async stop() {
            child.stdin.end();
            const code = await exited;
            if (code !== 0) throw new Error(`the Git load ended with code ${code}`);
            return JSON.parse(output.trim().split("\n").pop());
          },
        });
      }
    }, 50);
    exited.then((code) => {
      clearInterval(check);
      fail(new Error(`the Git load ended before it was ready (code ${code})`));
    });
  });
}

async function main() {
  const results = {
    machine: machine(),
    parameters: {
      SESSIONS,
      CYCLES,
      SAMPLES,
      FLOOD_BYTES,
      IDLE_MS,
      BURST_LINES,
      REPEATS,
      scrollback: "default",
    },
  };
  const port = await freePort();

  const startups = [];
  for (let run = 0; run < 3; run++) {
    const started = now();
    cli(["start", "--port", String(port)]);
    startups.push(now() - started);
    if (run < 2) cli(["stop", "--yes"]);
  }
  results.startupMs = distribution(startups.map((value) => round(value)));
  const daemonPid = daemonInfo().pid;
  results.version = (await api("GET", "/api/v1/status")).version;

  await sleep(3000);
  const idle = await cpuOver(daemonPid, IDLE_MS);
  results.idle = {
    rssMiB: mib(idle.rss),
    privateMiB: mib(idle.privateBytes),
    cpuPercent: round(idle.cpuPercent, 2),
  };

  const project = await api("POST", "/api/v1/projects", { path: gitRepository() });
  await api("POST", "/api/v1/agents", { id: "echo", name: "Echo", command: fixture, args: ["lines"] });
  await api("POST", "/api/v1/agents", {
    id: "flood",
    name: "Flood",
    command: fixture,
    args: ["flood", String(FLOOD_BYTES)],
  });
  await api("POST", "/api/v1/agents", {
    id: "burst",
    name: "Burst",
    command: fixture,
    args: ["stream", String(BURST_LINES), "ascii", "burst"],
  });
  const token = await browserToken();
  const load = options["git-load"] ? await startGitLoad(project.path, token) : null;

  const sessions = [];
  const clients = [];
  const memory = {};
  for (let index = 0; index < SESSIONS; index++) {
    const session = await api("POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: "echo",
      cols: 120,
      rows: 32,
    });
    sessions.push(session);
    const client = new TerminalClient(session.id, token);
    clients.push(client);
    await client.opened;
    await client.waitFor("READY");
    if (index === 0 || index === 3) {
      await sleep(2000);
      memory[index + 1] = mib(processSample(daemonPid).rss);
    }
  }
  await sleep(3000);
  const busy = await cpuOver(daemonPid, IDLE_MS);
  results.withSessions = {
    sessions: SESSIONS,
    viewers: clients.length,
    rssMiB: mib(busy.rss),
    privateMiB: mib(busy.privateBytes),
    cpuPercent: round(busy.cpuPercent, 2),
  };

  const echo = clients[0];
  const latencies = [];
  for (let index = 0; index < SAMPLES; index++) {
    const marker = `ping-${index}-${Math.random().toString(36).slice(2, 8)}`;
    const sent = now();
    echo.send(`${marker}\r`);
    await echo.waitFor(`LINE ${marker}`);
    latencies.push(round(now() - sent, 2));
  }
  results.inputEchoMs = distribution(latencies);
  results.memory = { oneSessionMiB: memory[1], fourSessionsMiB: memory[4] };

  const reconnects = [];
  for (let index = 0; index < SAMPLES / 10; index++) {
    const started = now();
    const client = new TerminalClient(sessions[1].id, token);
    await client.snapshot;
    reconnects.push(round(client.snapshotAt - started, 2));
    client.close();
  }
  results.reconnectMs = distribution(reconnects);

  const floodStarted = now();
  const flood = await api("POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: "flood",
    cols: 120,
    rows: 32,
  });
  const floodClient = new TerminalClient(flood.id, token);
  await floodClient.opened;
  await floodClient.waitFor("FLOOD DONE", 120_000);
  const floodSeconds = (now() - floodStarted) / 1000;
  const afterFlood = processSample(daemonPid);
  const snapshotTimes = [];
  let snapshotBytes = 0;
  for (let index = 0; index < SAMPLES / 10; index++) {
    const client = new TerminalClient(flood.id, token);
    await client.opened;
    await client.snapshot;
    snapshotTimes.push(round(client.snapshotAt - client.openedAt, 2));
    snapshotBytes = client.snapshotBytes;
    client.close();
  }
  results.snapshot = { ms: distribution(snapshotTimes), bytes: snapshotBytes };
  results.throughput = {
    bytesWritten: FLOOD_BYTES,
    bytesDelivered: floodClient.bytes,
    seconds: round(floodSeconds, 2),
    mibPerSecond: round(FLOOD_BYTES / 1024 ** 2 / floodSeconds, 1),
    rssAfterMiB: mib(afterFlood.rss),
  };
  floodClient.close();
  await api("POST", `/api/v1/sessions/${flood.id}/stop`);
  await api("DELETE", `/api/v1/sessions/${flood.id}`);

  const alone = [];
  const withStalled = [];
  const restores = [];
  const lags = [];
  const resyncs = [];
  for (let index = 0; index < REPEATS; index++) {
    const lone = await burstSession(project, token);
    const blocked = await burstSession(project, token, { stalled: true });
    const restored = await burstSession(project, token, { lateAfter: Math.floor(BURST_LINES / 5) });
    alone.push(lone.burstMs);
    withStalled.push(blocked.burstMs);
    restores.push(restored.restoreMs);
    lags.push(restored.lagMs);
    resyncs.push(lone.resyncs, blocked.resyncs, restored.resyncs);
  }
  results.slowClient = {
    lines: BURST_LINES,
    aloneMs: distribution(alone),
    stalledMs: distribution(withStalled),
    readerResyncs: resyncs.reduce((sum, count) => sum + count, 0),
  };
  results.restoration = { lines: BURST_LINES, restoreMs: distribution(restores), lagMs: distribution(lags) };

  const beforeCycles = processSample(daemonPid);
  const cycleTimes = [];
  const cyclePids = [];
  for (let index = 0; index < CYCLES; index++) {
    const started = now();
    const session = await api("POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: "echo",
      cols: 100,
      rows: 30,
    });
    cyclePids.push(session.process_id);
    await api("POST", `/api/v1/sessions/${session.id}/stop`);
    await api("DELETE", `/api/v1/sessions/${session.id}`);
    cycleTimes.push(round(now() - started, 2));
  }
  await sleep(1000);
  const afterCycles = processSample(daemonPid);
  results.createStopDelete = {
    cycles: CYCLES,
    cycleMs: distribution(cycleTimes),
    rssBeforeMiB: mib(beforeCycles.rss),
    rssAfterMiB: mib(afterCycles.rss),
    leftoverProcesses: cyclePids.filter(alive).length,
  };

  if (load) results.gitLoad = await load.stop();
  for (const client of clients) client.close();
  const agentPids = sessions.map((session) => session.process_id);
  const stopStarted = now();
  cli(["stop", "--yes"]);
  results.shutdown = {
    sessions: SESSIONS,
    ms: round(now() - stopStarted),
    leftoverProcesses: agentPids.filter(alive).length,
  };
  return results;
}

function report(results) {
  const lines = [
    `Agent Bridge ${results.version} on ${results.machine.os} (${results.machine.arch}), ${results.machine.cpu}, ${results.machine.cores} threads, ${results.machine.memoryGiB} GiB RAM`,
    "",
    `startup (agent-bridge start, p50 of 3)   ${results.startupMs.p50} ms`,
    `idle daemon                              ${results.idle.rssMiB} MiB RSS, ${results.idle.cpuPercent}% CPU`,
    `${results.withSessions.sessions} sessions + ${results.withSessions.viewers} attached terminals   ${results.withSessions.rssMiB} MiB RSS, ${results.withSessions.cpuPercent}% CPU`,
    `memory with 1 and 4 sessions             ${results.memory.oneSessionMiB} MiB, ${results.memory.fourSessionsMiB} MiB RSS`,
    `keystroke to echo (${results.inputEchoMs.count} samples)         p50 ${results.inputEchoMs.p50} ms, p95 ${results.inputEchoMs.p95} ms, p99 ${results.inputEchoMs.p99} ms`,
    `reconnection to the first snapshot       p50 ${results.reconnectMs.p50} ms, p95 ${results.reconnectMs.p95} ms`,
    `snapshot of a full scrollback            p50 ${results.snapshot.ms.p50} ms, p95 ${results.snapshot.ms.p95} ms, ${mib(results.snapshot.bytes)} MiB`,
    `${results.slowClient.lines} lines alone / with a stalled client  p50 ${results.slowClient.aloneMs.p50} ms / ${results.slowClient.stalledMs.p50} ms, reader resyncs ${results.slowClient.readerResyncs}`,
    `attach during ${results.restoration.lines} lines to caught up    p50 ${results.restoration.restoreMs.p50} ms, ${results.restoration.lagMs.p50} ms after the first client`,
    `output throughput                        ${results.throughput.mibPerSecond} MiB/s (${mib(results.throughput.bytesWritten)} MiB in ${results.throughput.seconds} s), RSS after ${results.throughput.rssAfterMiB} MiB`,
    `create/stop/delete (${results.createStopDelete.cycles} cycles)          p50 ${results.createStopDelete.cycleMs.p50} ms, p95 ${results.createStopDelete.cycleMs.p95} ms; RSS ${results.createStopDelete.rssBeforeMiB} -> ${results.createStopDelete.rssAfterMiB} MiB; ${results.createStopDelete.leftoverProcesses} leftover processes`,
    `stop with ${results.shutdown.sessions} running sessions              ${results.shutdown.ms} ms; ${results.shutdown.leftoverProcesses} leftover processes`,
  ];
  return lines.join("\n");
}

try {
  const results = await main();
  console.log(report(results));
  if (options.out) writeFileSync(options.out, `${JSON.stringify(results, null, 2)}\n`);
} finally {
  cleanup();
}
