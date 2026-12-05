#!/usr/bin/env node
import { writeFileSync } from "node:fs";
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
    out: { type: "string" },
  },
});
const SESSIONS = Number(options.sessions);
const CYCLES = Number(options.cycles);
const SAMPLES = Number(options.samples);
const FLOOD_BYTES = Number(options["flood-mb"]) * 1024 * 1024;
const IDLE_MS = Number(options["idle-seconds"]) * 1000;

const { fixture, cli, daemonInfo, api, browserToken, gitRepository, cleanup } =
  createHarness("agent-bridge-measure-");

class TerminalClient {
  constructor(sessionId, token) {
    const { port } = daemonInfo();
    this.text = "";
    this.bytes = 0;
    this.waiters = [];
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, [
      "agent-bridge.v1",
      `auth.${token}`,
    ]);
    this.socket.binaryType = "arraybuffer";
    this.decoder = new TextDecoder();
    this.opened = new Promise((done, fail) => {
      this.socket.onopen = () => done();
      this.socket.onerror = () => fail(new Error("terminal socket failed"));
    });
    this.socket.onmessage = (event) => {
      if (typeof event.data === "string") return;
      const frame = new Uint8Array(event.data);
      const offset = frame[0] === 1 ? 9 : frame[0] === 2 ? 13 : frame.length;
      const payload = frame.subarray(offset);
      this.bytes += payload.length;
      this.text = (this.text + this.decoder.decode(payload, { stream: true })).slice(-4096);
      this.waiters = this.waiters.filter(({ needle, done }) => {
        if (!this.text.includes(needle)) return true;
        done();
        return false;
      });
    };
  }

  waitFor(needle, timeout = 30_000) {
    if (this.text.includes(needle)) return Promise.resolve();
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`timed out waiting for ${needle}`)), timeout);
      this.waiters.push({
        needle,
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
    this.socket.close();
  }
}

async function main() {
  const results = { machine: machine(), parameters: { SESSIONS, CYCLES, SAMPLES, FLOOD_BYTES, IDLE_MS } };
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
  const token = await browserToken();

  const sessions = [];
  for (let index = 0; index < SESSIONS; index++) {
    sessions.push(
      await api("POST", "/api/v1/sessions", {
        project_id: project.id,
        profile_id: "echo",
        cols: 120,
        rows: 32,
      }),
    );
  }
  const clients = sessions.map((session) => new TerminalClient(session.id, token));
  await Promise.all(clients.map((client) => client.opened));
  await Promise.all(clients.map((client) => client.waitFor("READY")));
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
    `keystroke to echo (${results.inputEchoMs.count} samples)         p50 ${results.inputEchoMs.p50} ms, p95 ${results.inputEchoMs.p95} ms, p99 ${results.inputEchoMs.p99} ms`,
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
