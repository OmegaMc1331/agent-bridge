#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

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

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const suffix = process.platform === "win32" ? ".exe" : "";

function releaseBinary(name, override) {
  if (process.env[override]) return process.env[override];
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(Boolean);
  for (const target of targets) {
    const candidate = join(target, "release", `${name}${suffix}`);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`no release build of ${name}; run cargo build --release --workspace first`);
}

const bridge = releaseBinary("agent-bridge", "AGENT_BRIDGE_BIN");
const fixture = releaseBinary("bridge-fixture", "BRIDGE_FIXTURE_BIN");
const home = mkdtempSync(join(os.tmpdir(), "agent-bridge-measure-"));
const data = join(home, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
delete env.AGENT_BRIDGE_LOG;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.now();

function cli(args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`agent-bridge ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  }
  return result.stdout;
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function daemonInfo() {
  return JSON.parse(readFileSync(join(data, "daemon.json"), "utf8"));
}

async function api(method, path, body) {
  const { port, token } = daemonInfo();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

function cpuSeconds(text) {
  const [clock, fraction = "0"] = text.split(".");
  const parts = clock.split(/[:-]/).map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return seconds + Number(`0.${fraction}`);
}

function processSample(pid) {
  if (process.platform === "win32") {
    const script = `$p = Get-Process -Id ${pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64) $($p.TotalProcessorTime.TotalMilliseconds)"`;
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
    });
    const [rss, privateBytes, cpuMs] = out
      .trim()
      .split(/\s+/)
      .map((value) => Number(value.replace(",", ".")));
    return { rss, privateBytes, cpuMs };
  }
  if (process.platform === "linux") {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const kib = (field) => Number(new RegExp(`${field}:\\s+(\\d+)`).exec(status)?.[1] ?? 0) * 1024;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100;
    const cpuMs = ((Number(fields[11]) + Number(fields[12])) * 1000) / hz;
    return { rss: kib("VmRSS"), privateBytes: kib("RssAnon"), cpuMs };
  }
  const out = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" }).trim();
  const [rssKib, time] = out.split(/\s+/);
  return { rss: Number(rssKib) * 1024, privateBytes: null, cpuMs: cpuSeconds(time) * 1000 };
}

async function cpuOver(pid, ms) {
  const before = processSample(pid);
  const start = now();
  await sleep(ms);
  const after = processSample(pid);
  const elapsed = now() - start;
  return { ...after, cpuPercent: ((after.cpuMs - before.cpuMs) / elapsed) * 100 };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

function distribution(values) {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: Math.max(...values),
  };
}

async function browserToken() {
  const { code } = await api("POST", "/api/v1/auth/launch-code");
  const { port } = daemonInfo();
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return (await response.json()).token;
}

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

function gitRepository() {
  const repo = join(home, "repo");
  mkdirSync(repo);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Agent Bridge Measurements",
        "-c",
        "user.email=measure@agent-bridge.invalid",
        "-c",
        "init.defaultBranch=main",
        "-c",
        "commit.gpgsign=false",
        "-C",
        repo,
        ...args,
      ],
      { stdio: "pipe" },
    );
  git("init", "--quiet");
  writeFileSync(join(repo, "README.md"), "measurements\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  return repo;
}

function machine() {
  let commit = null;
  try {
    commit = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    commit = null;
  }
  return {
    os: `${os.type()} ${os.release()}`,
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model.trim() ?? "unknown",
    cores: os.cpus().length,
    memoryGiB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    commit,
  };
}

const mib = (bytes) => (bytes === null ? null : Math.round((bytes / 1024 ** 2) * 10) / 10);
const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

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
  spawnSync(bridge, ["stop", "--yes"], { env });
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
