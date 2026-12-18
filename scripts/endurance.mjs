#!/usr/bin/env node
// S-14, prolonged runtime and integration recovery (and S-15, the same with more projects, sessions
// that print on their own, and terminal viewers that reconnect, read slowly or freeze): ten sessions echoing
// what browser clients type, several working trees, event sockets, a hundred
// event subscriptions, twenty integration clients that saturate the API in
// waves, Git reads, adapter events, token and run lifecycles, session
// cycles, and daemon restarts (one stop, one kill), all at once for the
// given time. Everything is synthetic: the agents are the test fixture.
//
// It fails when an answer is unexpected, an event is lost by a client that
// resumes, a terminal echo is lost, a revoked or expired subscription is not
// told within the bound, a run is relaunched by itself, an ended run's
// credential still works, or resources are still held once the load stops.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { LatencyHistogram, alive, createHarness, machine, mib, now, processSampleAsync, round, sleep } from "./harness.mjs";
import { TokenLedger } from "./token-ledger.mjs";

const { values: options } = parseArgs({
  options: {
    minutes: { type: "string", default: "30" },
    sessions: { type: "string", default: "10" },
    worktrees: { type: "string", default: "3" },
    readers: { type: "string", default: "20" },
    subscriptions: { type: "string", default: "90" },
    restarts: { type: "string", default: "2" },
    "sample-seconds": { type: "string", default: "10" },
    "idle-seconds": { type: "string", default: "60" },
    out: { type: "string" },
    // Each sample is also appended to this file as it is taken, so a long run that is cut short leaves its
    // measurements behind.
    progress: { type: "string" },
    scenario: { type: "string", default: "S-14" },
    projects: { type: "string", default: "1" },
    tickers: { type: "string", default: "0" },
    viewers: { type: "string", default: "0" },
    "session-cycle-minutes": { type: "string", default: "0" },
    // How often to time the daemon's health check (0: never). It reads neither the database nor Git, so
    // a slow answer while the test process was running is the daemon, or the machine, not scheduled.
    "probe-seconds": { type: "string", default: "0" },
  },
});
const SCENARIO = options.scenario;
const PROJECTS = Number(options.projects);
const TICKERS = Number(options.tickers);
const VIEWERS = Number(options.viewers);
const SESSION_CYCLE_MS = Number(options["session-cycle-minutes"]) * 60_000;
// A viewer that stops speaking is released within the daemon's detach delay (docs/terminal-protocol.md#liveness).
const FROZEN_RELEASE_BOUND_MS = 120_000 + 15_000;
const DURATION_MS = Number(options.minutes) * 60_000;
const SESSIONS = Number(options.sessions);
const WORKTREES = Number(options.worktrees);
const READERS = Number(options.readers);
const SUBSCRIPTIONS = Number(options.subscriptions);
const RESTARTS = Number(options.restarts);
const SAMPLE_MS = Number(options["sample-seconds"]) * 1000;
const PROBE_MS = Number(options["probe-seconds"]) * 1000;
const IDLE_MS = Number(options["idle-seconds"]) * 1000;
const API = "/api/integrations/v1";
// The bounds this run holds the daemon to (docs/event-stream-security.md).
const REVOCATION_BOUND_MS = 1000;
const EXPIRY_BOUND_MS = 2000;
const READ_SCOPES = [
  "projects:read",
  "repositories:read",
  "worktrees:read",
  "git:status:read",
  "sessions:read",
  "executions:read",
  "metrics:read",
  "events:read",
  "notifications:read",
];

if (options.progress) mkdirSync(dirname(options.progress), { recursive: true });
const harness = createHarness("agent-bridge-endurance-");
const { fixture, home, cli, daemonInfo, api, browserToken, gitRepository, cleanup } = harness;

const results = {
  machine: machine(),
  scenario: SCENARIO,
  options: { minutes: Number(options.minutes), sessions: SESSIONS, worktrees: WORKTREES, readers: READERS, subscriptions: SUBSCRIPTIONS, restarts: RESTARTS, projects: PROJECTS, tickers: TICKERS, viewers: VIEWERS, sessionCycleMinutes: Number(options["session-cycle-minutes"]) },
  samples: [],
  restarts: [],
  errors: [],
  counts: {},
  latency: Object.fromEntries(["echo", "revocation", "expiry", "frozenRelease", "viewerAttach", ...(PROBE_MS > 0 ? ["health"] : [])].map((name) => [name, new LatencyHistogram()])),
  slowHealth: [],
  harnessStalls: { longestMs: 0, overOneSecond: [] },
  overBound: [],
  tolerated: [],
};
const count = (name, by = 1) => (results.counts[name] = (results.counts[name] ?? 0) + by);
let restarting = false;
let restarts = 0;
let stopping = false;
const startedAt = now();
const elapsed = () => Math.round((now() - startedAt) / 1000);

// The harness's own stalls: every latency it measures across one includes it.
const STALL_TICK_MS = 100;
const stalls = []; // { at, ms }: the test process ran nothing for ms, until at
let lastTick = now();
setInterval(() => {
  const late = now() - lastTick - STALL_TICK_MS;
  lastTick = now();
  results.harnessStalls.longestMs = Math.max(results.harnessStalls.longestMs, round(late));
  if (late > 1000) results.harnessStalls.overOneSecond.push({ at: elapsed(), ms: round(late) });
  if (late > 200) {
    stalls.push({ at: lastTick, ms: late });
    if (stalls.length > 5000) stalls.shift();
  }
}, STALL_TICK_MS).unref();

// The test process's event-loop delay, read and reset at each sample.
const eventLoop = monitorEventLoopDelay({ resolution: 20 });
eventLoop.enable();
let slowestHealth = 0; // the daemon's slowest health check since the last sample

// How busy the whole machine is, each second, from the processor times of every core.
const loads = []; // { at, busy } with busy from 0 to 1
const cpuTimes = () =>
  os.cpus().reduce(
    (sum, cpu) => {
      const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
      return { idle: sum.idle + cpu.times.idle, total: sum.total + total };
    },
    { idle: 0, total: 0 },
  );
let lastCpu = cpuTimes();
setInterval(() => {
  const times = cpuTimes();
  const total = times.total - lastCpu.total;
  loads.push({ at: now(), busy: total > 0 ? 1 - (times.idle - lastCpu.idle) / total : 0 });
  lastCpu = times;
  if (loads.length > 30_000) loads.shift();
}, 1000).unref();
const busyBetween = (from, to) => {
  const seen = loads.filter((load) => load.at >= from && load.at <= to + 1000);
  return seen.length ? seen.reduce((sum, load) => sum + load.busy, 0) / seen.length : null;
};

// Why a latency went over its bound. It stays a failure whatever the cause; the cause tells a slow
// daemon from a test process that was not running (L-17) or a machine with no processor time left.
const stalledBetween = (from, to) => stalls.filter((stall) => stall.at >= from && stall.at - stall.ms <= to).reduce((sum, stall) => sum + stall.ms, 0);

function overBound(kind, from, to, bound) {
  const late = to - from;
  const stalled = stalledBetween(from, to);
  const busy = busyBetween(from, to);
  const cause = stalled >= late - bound ? "test process stalled" : busy !== null && busy >= 0.95 ? "machine saturated" : "product";
  results.overBound.push({ at: elapsed(), kind, ms: round(late), stalledMs: round(stalled), machineBusy: busy === null ? null : round(busy * 100), cause });
  failure(kind, `${round(late)} ms (${cause})`);
}

function failure(what, detail) {
  if (restarting || stopping) {
    if (results.tolerated.length < 50) results.tolerated.push({ at: elapsed(), what, detail: String(detail).slice(0, 300) });
    return count("tolerated_during_restart");
  }
  count("errors");
  if (results.errors.length < 200) results.errors.push({ at: elapsed(), what, detail: String(detail).slice(0, 300) });
}

const port = () => daemonInfo().port;

// After a restart, kept-alive connections to the previous daemon are reset
// on first use: the request never reached the new daemon, so it is sent again.
async function retried(send) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const code = error?.cause?.code;
      if (attempt >= 3 || !["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(code)) throw error;
      count("stale_connections");
      await sleep(100);
    }
  }
}

async function call(token, method, path, { body, version = "1.1", signal } = {}) {
  const headers = { Authorization: `Bearer ${token}`, "Agent-Bridge-API-Version": version };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await retried(() =>
    fetch(`http://127.0.0.1:${port()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(30_000),
    }),
  );
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, body: json, retryAfter: Number(response.headers.get("retry-after") ?? 1) };
}

// Tokens the test made to delete, until each deletion is answered; see token-ledger.mjs, whose
// recovery after a cut is tested by token-ledger.test.mjs (RC-35).
const ledger = new TokenLedger();
let named = 0;

async function createToken(owner, scopes, { resources, deleted = false } = {}) {
  const body = { name: `endurance ${++named}`, scopes };
  if (resources) body.resources = resources;
  if (deleted) ledger.creating(body.name);
  const created = await call(owner, "POST", "/api/v1/integration-tokens", { body });
  if (created.status !== 201) throw new Error(`token: ${created.status} ${JSON.stringify(created.body)}`);
  if (deleted) ledger.created(body.name, created.body.token.id);
  return { id: created.body.token.id, secret: created.body.secret };
}

async function deleteToken(id) {
  const answer = await call(current(), "DELETE", `/api/v1/integration-tokens/${id}`);
  if (answer.status === 204 || answer.status === 404) ledger.gone(id);
  return answer.status;
}

// The program a process id belongs to now, by its file name.
function programOf(pid) {
  const listed =
    process.platform === "win32"
      ? spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout.split(",")[0]
      : spawnSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).stdout;
  return basename((listed ?? "").replaceAll('"', "").trim());
}

// The daemon's warnings and errors over the whole run, the logs going with the home at the end: the
// last thousand, each without the text of the statement a slow one names (its summary and time stay),
// so that a failure can be set against what the daemon met at that moment.
function daemonWarnings() {
  const folder = join(home, "data", "logs");
  const lines = [];
  for (const name of existsSync(folder) ? readdirSync(folder).sort() : []) {
    for (const line of readFileSync(join(folder, name), "utf8").split("\n")) {
      if (/\b(WARN|ERROR)\b/.test(line)) lines.push(line.replace(/db\.statement="(?:[^"\\]|\\.)*"/, "db.statement=…"));
    }
  }
  return { count: lines.length, last: lines.slice(-1000) };
}

// Tokens are given whole days at most; while the daemon is stopped, a batch
// is set to expire at moments spread over its next lifetime.
function setExpiries(tokens, from, spacingMs) {
  const database = new DatabaseSync(join(home, "data", "agent-bridge.db"));
  try {
    const update = database.prepare("UPDATE integration_tokens SET expires_at = ? WHERE id = ?");
    tokens.forEach((token, index) => {
      token.expiresAt = from + (index + 1) * spacingMs;
      update.run(token.expiresAt, token.id);
    });
  } finally {
    database.close();
  }
}

// An event stream read line by line, resumable with the last id received.
class EventStream {
  constructor(token, { record = false, slow = false, onEnd } = {}) {
    this.token = token;
    this.record = record;
    this.slow = slow;
    this.onEnd = onEnd;
    this.ids = record ? new Set() : null;
    this.last = undefined;
    this.notices = [];
    this.closed = false;
    this.controller = null;
  }

  async open() {
    this.controller = new AbortController();
    const headers = { Authorization: `Bearer ${this.token}`, "Agent-Bridge-API-Version": "1.1" };
    if (this.last) headers["Last-Event-ID"] = this.last;
    const response = await fetch(`http://127.0.0.1:${port()}${API}/events/stream`, {
      headers,
      signal: this.controller.signal,
    });
    if (response.status !== 200) {
      const text = await response.text();
      return { status: response.status, body: text };
    }
    this.reading = this.read(response.body.getReader());
    return { status: 200 };
  }

  async read(reader) {
    const decoder = new TextDecoder();
    let buffer = "";
    let frame = { event: "", id: undefined, data: "" };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, index).replace(/\r$/, "");
          buffer = buffer.slice(index + 1);
          if (line === "") {
            if (frame.event) this.frame(frame);
            frame = { event: "", id: undefined, data: "" };
          } else if (line.startsWith("event:")) frame.event = line.slice(6).trim();
          else if (line.startsWith("id:")) frame.id = line.slice(3).trim();
          else if (line.startsWith("data:")) frame.data += line.slice(5).trimStart();
        }
        if (this.slow) await sleep(2000);
      }
    } catch {
      // Aborted, or cut by a daemon restart.
    }
    this.onEnd?.(this);
  }

  frame(frame) {
    if (frame.event === "supervision_event") {
      this.last = frame.id;
      this.ids?.add(frame.id);
      count("events_delivered");
      return;
    }
    if (frame.event === "ready") {
      const data = JSON.parse(frame.data);
      if (data.after_id) this.last = this.last ?? data.after_id;
      return;
    }
    this.notices.push({ kind: frame.event, data: frame.data, at: now() });
    this.waiter?.(frame.event);
  }

  next(kinds, timeout) {
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        done(null);
      }, timeout);
      this.waiter = (kind) => {
        if (!kinds.includes(kind)) return;
        clearTimeout(timer);
        this.waiter = null;
        done({ kind, at: now() });
      };
    });
  }

  close() {
    this.closed = true;
    this.controller?.abort();
  }
}

// A browser terminal client typing lines into an echoing session.
class Typist {
  constructor(session, token) {
    this.session = session;
    this.token = token;
    this.counter = 0;
    this.pending = new Map();
    this.text = "";
  }

  connect() {
    return new Promise((done) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port()}/ws/v1/sessions/${this.session.id}`, [
        "agent-bridge.v1",
        `auth.${this.token}`,
      ]);
      socket.binaryType = "arraybuffer";
      const decoder = new TextDecoder();
      // The typist is the person at the keyboard: with viewers around (S-15), one may have attached first
      // and hold control, so it takes control as the Take control button would.
      socket.onopen = () => {
        socket.send('{"type":"take_control"}');
        done(true);
      };
      socket.onerror = () => done(false);
      const heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}');
      }, 10_000);
      socket.onclose = () => {
        clearInterval(heartbeat);
        if (this.socket === socket) this.socket = null;
      };
      socket.onmessage = (event) => {
        if (typeof event.data === "string") return;
        const frame = new Uint8Array(event.data);
        const offset = frame[0] === 1 ? 9 : frame[0] === 2 ? 13 : frame.length;
        this.text = (this.text + decoder.decode(frame.subarray(offset), { stream: true })).slice(-8192);
        for (const [tick, sent] of this.pending) {
          if (this.text.includes(`LINE ${tick}\r`) || this.text.includes(`LINE ${tick}\n`)) {
            results.latency.echo.record(now() - sent);
            this.pending.delete(tick);
          }
        }
      };
      this.socket = socket;
    });
  }

  async run(until) {
    while (now() < until && !stopping) {
      if (restarting) {
        await sleep(500);
        continue;
      }
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
        if (!(await this.connect())) {
          await sleep(1000);
          continue;
        }
        await sleep(300);
      }
      const tick = `${this.session.label}-${++this.counter}`;
      this.pending.set(tick, now());
      try {
        this.socket.send(new TextEncoder().encode(`${tick}\r`));
        count("keystrokes");
      } catch {
        this.pending.delete(tick);
      }
      await sleep(250);
      for (const [pendingTick, sent] of this.pending) {
        if (now() - sent > 10_000) {
          this.pending.delete(pendingTick);
          if (restarting) continue;
          count("echoes_lost");
          failure("echo lost", pendingTick);
        }
      }
    }
  }

  close() {
    this.socket?.close();
  }
}

// A terminal viewer of a session, beside its typist or alone: it reconnects again and again, or reads
// slowly (a raw socket that stops reading for a while, so the daemon's sends back up), or freezes
// (attaches, then never speaks), which the daemon must release with close code 4001.
class Viewer {
  constructor(session, kind) {
    this.session = session;
    this.kind = kind;
  }

  async run(until) {
    while (now() < until && !stopping) {
      if (restarting) {
        await sleep(500);
        continue;
      }
      const generation = restarts;
      const cycle = this.session.cycles ?? 0;
      try {
        if (this.kind === "slow") await this.slowVisit(until);
        else await this.visit(until, generation);
      } catch (error) {
        if (restarts === generation && !restarting && (this.session.cycles ?? 0) === cycle) failure(`${this.kind} viewer`, error);
      }
      await sleep(1000 + Math.random() * 4000);
    }
  }

  visit(until, generation) {
    return new Promise((done) => {
      const opened = now();
      const cycle = this.session.cycles ?? 0;
      const socket = new WebSocket(`ws://127.0.0.1:${port()}/ws/v1/sessions/${this.session.id}`, ["agent-bridge.v1", `auth.${current()}`]);
      socket.binaryType = "arraybuffer";
      let attached = false;
      let heartbeat = null;
      const stay = this.kind === "frozen" ? FROZEN_RELEASE_BOUND_MS + 5000 : 10_000 + Math.random() * 30_000;
      const leave = setTimeout(() => socket.close(), stay);
      const watch = setInterval(() => {
        if (stopping || now() >= until) socket.close();
      }, 1000);
      socket.onmessage = (event) => {
        if (attached || typeof event.data !== "string") return;
        if (JSON.parse(event.data).type !== "attached") return;
        attached = true;
        results.latency.viewerAttach.record(now() - opened);
        count(`${this.kind}_viewer_attached`);
        if (this.kind !== "frozen") {
          heartbeat = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('{"type":"ping"}'), 10_000);
        }
      };
      socket.onclose = (event) => {
        clearTimeout(leave);
        clearInterval(watch);
        clearInterval(heartbeat);
        // A daemon restart, the end of the run, or the session being stopped closes the socket first.
        const cut = restarts !== generation || restarting || stopping || now() >= until || (this.session.cycles ?? 0) !== cycle;
        if (!attached && !cut) failure(`${this.kind} viewer`, `closed before attaching (${event.code})`);
        if (this.kind === "frozen" && attached && !cut) {
          if (event.code === 4001) {
            results.latency.frozenRelease.record(now() - opened);
            count("frozen_viewers_released");
          } else {
            failure("frozen viewer", `not released: closed with ${event.code} after ${round(now() - opened)} ms`);
          }
        }
        done();
      };
    });
  }

  slowVisit(until) {
    return new Promise((done) => {
      const socket = net.connect(port(), "127.0.0.1");
      const key = Buffer.from(String(Math.random())).toString("base64");
      socket.write(
        `GET /ws/v1/sessions/${this.session.id} HTTP/1.1\r\nHost: 127.0.0.1:${port()}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: agent-bridge.v1, auth.${current()}\r\n\r\n`,
      );
      const ping = () => {
        const payload = Buffer.from('{"type":"ping"}');
        const mask = Buffer.from([1, 2, 3, 4]);
        const masked = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
        if (!socket.destroyed) socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
      };
      const heartbeat = setInterval(ping, 10_000);
      let upgraded = false;
      socket.on("data", (chunk) => {
        if (!upgraded) {
          upgraded = chunk.toString("latin1").startsWith("HTTP/1.1 101");
          if (!upgraded) socket.destroy(new Error(`upgrade refused: ${chunk.toString("latin1").split("\r\n")[0]}`));
          else count("slow_viewer_attached");
        }
        count("slow_viewer_bytes", chunk.length);
      });
      // Read for 10 s, stop reading for 30 s, read for 10 s more, leave.
      const pause = setTimeout(() => socket.pause(), 10_000);
      const resume = setTimeout(() => socket.resume(), 40_000);
      const leave = setTimeout(() => socket.end(), 50_000);
      const watch = setInterval(() => {
        if (stopping || now() >= until) socket.destroy();
      }, 1000);
      socket.on("error", () => {});
      socket.on("close", () => {
        for (const timer of [pause, resume, leave]) clearTimeout(timer);
        clearInterval(heartbeat);
        clearInterval(watch);
        done();
      });
    });
  }
}

const ownerToken = { value: null };
const current = () => ownerToken.value;

async function main() {
  cli(["start"]);
  ownerToken.value = await browserToken();
  const owner = ownerToken.value;
  const repo = gitRepository();
  const project = await api("POST", "/api/v1/projects", { path: repo });
  for (let index = 1; index < WORKTREES; index++) {
    execFileSync("git", ["-C", repo, "worktree", "add", "--quiet", "-b", `endurance-${index}`, join(home, `tree-${index}`)], { stdio: "pipe" });
  }
  for (let index = 1; index < WORKTREES; index++) {
    await api("POST", `/api/v1/projects/${project.id}/worktrees/import`, { path: join(home, `tree-${index}`) });
  }
  const treeIds = (await api("GET", `/api/v1/projects/${project.id}/worktrees`)).worktrees.map((tree) => tree.id);
  const profile = (id, args, extra = {}) =>
    api("POST", "/api/v1/agents", { id, name: id, command: fixture, args, ...extra });
  await profile("echo", ["lines"]);
  await profile("short", ["exit", "0"]);
  await api("POST", "/api/v1/integrations", {
    manifest_version: 1, id: "endurance-adapter", name: "Endurance adapter", version: "1.0.0",
    type: "adapter", agent: "Fixture", protocol_version: "1.0",
    permissions: ["agent-events:write"], capabilities: ["turn_started", "turn_completed"],
  });
  await api("POST", "/api/v1/integrations/endurance-adapter/enable", { confirm: true });
  await profile("observed", ["write-env", "adapter-env.json", "AGENT_BRIDGE_URL", "AGENT_BRIDGE_ADAPTER_TOKEN", "AGENT_BRIDGE_ADAPTER", "AGENT_BRIDGE_SESSION_ID", "AGENT_BRIDGE_EXECUTION_ID"], { adapter: "endurance-adapter" });

  const sessions = [];
  for (let index = 0; index < SESSIONS; index++) {
    const session = await api("POST", "/api/v1/sessions", {
      project_id: project.id, profile_id: "echo", worktree_id: treeIds[index % treeIds.length], cols: 100, rows: 30,
    });
    sessions.push({ id: session.id, label: `s${index}` });
  }
  // The adapter run writes its credential into its working tree.
  const observed = await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "observed", cols: 80, rows: 24 });

  // S-15: more projects, sessions that print on their own (bursts every half second, silent for 15 s
  // after every twentieth), and viewers.
  const projects = [project];
  for (let index = 1; index < PROJECTS; index++) {
    const path = join(home, `repo-${index}`);
    mkdirSync(path);
    const git = (...args) => execFileSync("git", ["-c", "user.name=Endurance", "-c", "user.email=endurance@agent-bridge.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { stdio: "pipe" });
    git("init", "--quiet");
    writeFileSync(join(path, "README.md"), `project ${index}\n`);
    git("add", ".");
    git("commit", "--quiet", "-m", "init");
    projects.push(await api("POST", "/api/v1/projects", { path }));
  }
  if (TICKERS > 0) await profile("ticker", ["ticker", "20", "500", "20", "15000"]);
  const tickers = [];
  for (let index = 0; index < TICKERS; index++) {
    const target = projects[index % projects.length];
    const session = await api("POST", "/api/v1/sessions", { project_id: target.id, profile_id: "ticker", cols: 100, rows: 30 });
    tickers.push({ id: session.id, label: `t${index}` });
  }
  const viewed = [...sessions, ...tickers];
  const viewers = Array.from({ length: VIEWERS }, (_, index) =>
    new Viewer(viewed[index % viewed.length], ["reconnecting", "reconnecting", "slow", "frozen"][index % 4]),
  );
  const envFile = join(repo, "adapter-env.json");

  const fixedTokens = [];
  const allToken = await createToken(owner, READ_SCOPES);
  const scopedToken = await createToken(owner, READ_SCOPES, { resources: { kind: "projects", ids: [project.id] } });
  fixedTokens.push(allToken, scopedToken);
  const readerTokens = [];
  for (let index = 0; index < READERS; index++) readerTokens.push(await createToken(owner, READ_SCOPES));
  fixedTokens.push(...readerTokens);
  const subscriberTokens = [];
  for (let index = 0; index < Math.ceil(SUBSCRIPTIONS / 10); index++) subscriberTokens.push(await createToken(owner, ["events:read"]));
  fixedTokens.push(...subscriberTokens);
  const auditStart = async (token) => (await call(token.secret, "GET", `${API}/events?limit=1`)).body.events[0]?.id;

  const expiringBatches = [];
  for (let batch = 0; batch < RESTARTS; batch++) {
    const tokens = [];
    for (let index = 0; index < 8; index++) tokens.push(await createToken(owner, ["events:read"], { deleted: true }));
    expiringBatches.push(tokens);
  }

  await sleep(5000);
  const baseline = await sample("baseline");
  const until = now() + DURATION_MS;

  const typists = sessions.map((session) => new Typist(session, owner));
  const typing = typists.map((typist) => typist.run(until));

  // Two clients that resume after any interruption and must miss nothing.
  const auditors = [new EventStream(allToken.secret, { record: true }), new EventStream(scopedToken.secret, { record: true })];
  const auditFrom = [await auditStart(allToken), await auditStart(scopedToken)];
  auditors.forEach((auditor, index) => (auditor.last = auditFrom[index]));
  const keepOpen = async (stream) => {
    while (!stream.closed && !stopping) {
      if (!restarting) {
        try {
          const opened = await stream.open();
          if (opened.status === 200) await stream.reading;
          else if (opened.status !== 429) failure("auditor stream", `${opened.status} ${opened.body}`);
        } catch (error) {
          failure("auditor stream", error);
        }
      }
      await sleep(1000);
    }
  };
  const auditing = auditors.map(keepOpen);

  const background = [];
  for (let index = 0; index < SUBSCRIPTIONS; index++) {
    const token = subscriberTokens[Math.floor(index / 10)].secret;
    background.push(new EventStream(token, { slow: index % 3 === 0 }));
  }
  const following = background.map(keepOpen);

  const eventSockets = [0, 1, 2].map(() => ({ socket: null }));
  const eventSocketLoop = (async () => {
    while (now() < until && !stopping) {
      for (const client of eventSockets) {
        if (restarting) break;
        if (!client.socket || client.socket.readyState === WebSocket.CLOSED) {
          client.socket = new WebSocket(`ws://127.0.0.1:${port()}/ws/v1/events`, ["agent-bridge.v1", `auth.${current()}`]);
          client.socket.onmessage = () => count("event_socket_messages");
          count("event_socket_connections");
        } else if (Math.random() < 0.05) {
          client.socket.close();
        }
      }
      await sleep(5000);
    }
    for (const client of eventSockets) client.socket?.close();
  })();

  // Twenty integration clients: light reads, and a minute of saturation
  // every five minutes.
  const readPaths = [
    `${API}/sessions`,
    `${API}/events?limit=50`,
    ...treeIds.map((id) => `${API}/worktrees/${id}/status`),
    ...sessions.slice(0, 3).map((session) => `${API}/sessions/${session.id}/metrics?range=5m`),
  ];
  const saturating = () => Math.floor((now() - startedAt) / 60_000) % 5 === 4;
  const reading = readerTokens.map(async (token, index) => {
    const lanes = Array.from({ length: 4 }, async (_, lane) => {
      let step = index + lane;
      while (now() < until && !stopping) {
        if (restarting) {
          await sleep(500);
          continue;
        }
        const busy = saturating();
        if (!busy && lane > 0) {
          await sleep(1000);
          continue;
        }
        const path = readPaths[step++ % readPaths.length];
        try {
          const answer = await call(token.secret, "GET", path);
          count(`read_${answer.status}`);
          if (answer.status === 429) await sleep(answer.retryAfter * 1000);
          else if (answer.status !== 200) failure("read", `${path} ${answer.status} ${JSON.stringify(answer.body)}`);
        } catch (error) {
          failure("read", `${path} ${error}`);
        }
        if (!busy) await sleep(200);
      }
    });
    await Promise.all(lanes);
  });

  // Git reads through the internal API, as the web interface makes them.
  const gitReading = (async () => {
    while (now() < until && !stopping) {
      if (!restarting) {
        for (const id of treeIds) {
          try {
            const answer = await call(current(), "GET", `/api/v1/worktrees/${id}/status`);
            count("git_reads");
            if (answer.status !== 200) failure("git read", answer.status);
          } catch (error) {
            failure("git read", error);
          }
        }
      }
      await sleep(2000);
    }
  })();

  // Tokens that expire and tokens revoked while their stream is open.
  const lifecycle = (async () => {
    while (now() < until && !stopping) {
      if (restarting) {
        await sleep(500);
        continue;
      }
      // A stream cut by a restart is told nothing, whatever the daemon does.
      const generation = restarts;
      let step = "create";
      try {
        const revoked = await createToken(current(), ["events:read"], { deleted: true });
        step = "stream";
        const live = new EventStream(revoked.secret);
        if ((await live.open()).status === 200) {
          await sleep(200);
          const asked = now();
          const waiting = live.next(["token_revoked", "shutdown"], 15_000);
          step = "revoke";
          await call(current(), "POST", `/api/v1/integration-tokens/${revoked.id}/revoke`);
          const told = await waiting;
          if (told?.kind === "token_revoked") {
            const late = told.at - asked;
            results.latency.revocation.record(late);
            if (late > REVOCATION_BOUND_MS) overBound("revocation", asked, told.at, REVOCATION_BOUND_MS);
          } else if (restarting || restarts !== generation) count("revocations_cut_by_restart");
          else failure("revocation", `told ${told?.kind ?? "nothing"}`);
          live.close();
        }
        step = "delete";
        await deleteToken(revoked.id);
        count("tokens_revoked");
      } catch (error) {
        failure("token lifecycle", `${step}: ${error} ${error?.cause?.code ?? ""}`);
      }
      await sleep(1000);
    }
  })();

  // Adapter events, and a new run every minute: the credential of an ended
  // run must be refused.
  const readCredential = async (previous) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const env = JSON.parse(readFileSync(envFile, "utf8"));
        if (env.AGENT_BRIDGE_EXECUTION_ID && env.AGENT_BRIDGE_EXECUTION_ID !== previous) return env;
      } catch {
        // Not written yet.
      }
      await sleep(200);
    }
    return null;
  };
  const ingesting = (async () => {
    let env = await readCredential();
    let turn = 0;
    let lastRun = now();
    while (now() < until && !stopping) {
      if (restarting || !env) {
        await sleep(500);
        if (!restarting && !env) env = await readCredential();
        continue;
      }
      const event = {
        protocol_version: "1.0", event_id: crypto.randomUUID(), source: env.AGENT_BRIDGE_ADAPTER,
        session_id: env.AGENT_BRIDGE_SESSION_ID, execution_id: env.AGENT_BRIDGE_EXECUTION_ID,
        event_type: turn++ % 2 === 0 ? "turn_started" : "turn_completed", occurred_at: Date.now(), payload: {},
      };
      try {
        const answer = await call(env.AGENT_BRIDGE_ADAPTER_TOKEN, "POST", `${API}/agent-events`, { body: event });
        count(`ingest_${answer.status}`);
        if (answer.status === 401) {
          const fresh = await readCredential(env.AGENT_BRIDGE_EXECUTION_ID);
          if (fresh) {
            env = fresh;
            count("credentials_replaced");
            continue;
          }
        }
        if (answer.status === 429) await sleep(answer.retryAfter * 1000);
        else if (answer.status !== 202 && answer.status !== 200) failure("ingest", `${answer.status} ${JSON.stringify(answer.body)}`);
      } catch (error) {
        failure("ingest", error);
      }
      if (now() - lastRun > 60_000 && !restarting) {
        lastRun = now();
        const previous = env;
        try {
          const restarted = await call(current(), "POST", `/api/v1/sessions/${observed.id}/restart`);
          if (restarted.status !== 200) {
            // The run did not end, so its credential is not tested: the failed restart is the error.
            failure("run cycle", `restart answered ${restarted.status} ${JSON.stringify(restarted.body)}`);
          } else {
            env = await readCredential(previous.AGENT_BRIDGE_EXECUTION_ID);
            const stale = await call(previous.AGENT_BRIDGE_ADAPTER_TOKEN, "POST", `${API}/agent-events`, {
              body: { ...event, event_id: crypto.randomUUID(), occurred_at: Date.now() },
            });
            count("runs_cycled");
            if (stale.status !== 401) failure("ended run credential", `answered ${stale.status}`);
          }
        } catch (error) {
          failure("run cycle", error);
        }
      }
      await sleep(500);
    }
  })();

  // Short sessions created and deleted.
  const cycling = (async () => {
    while (now() < until && !stopping) {
      if (!restarting) {
        try {
          const session = await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "short", cols: 80, rows: 24 });
          await sleep(3000);
          await api("DELETE", `/api/v1/sessions/${session.id}`);
          count("sessions_cycled");
        } catch (error) {
          failure("session cycle", error);
        }
      }
      await sleep(10_000);
    }
  })();

  const probing = (async () => {
    while (PROBE_MS > 0 && now() < until && !stopping) {
      await sleep(PROBE_MS);
      if (restarting) continue;
      const started = now();
      try {
        await (await fetch(`http://127.0.0.1:${port()}/api/v1/health`)).arrayBuffer();
      } catch {
        if (!restarting) count("health_probe_failed");
        continue;
      }
      const ms = now() - started;
      results.latency.health.record(ms);
      slowestHealth = Math.max(slowestHealth, ms);
      if (ms > 500 && results.slowHealth.length < 1000) {
        results.slowHealth.push({ at: elapsed(), ms: round(ms), stalledMs: round(stalledBetween(started, now())), machineBusy: round((busyBetween(started, now()) ?? 0) * 100) });
      }
    }
  })();

  const sampling = (async () => {
    while (now() < until && !stopping) {
      await sleep(SAMPLE_MS);
      if (!restarting) await sample("load").catch((error) => failure("sample", error));
    }
  })();

  // A stream on each token of a batch, told when the token expires.
  const expiring = [];
  const watchExpiry = async (token) => {
    await sleep(3000);
    const stream = new EventStream(token.secret);
    const opened = await stream.open();
    if (opened.status !== 200) {
      failure("expiring stream", `${opened.status} ${opened.body}`);
      return;
    }
    const told = await stream.next(["token_expired", "token_revoked", "shutdown"], token.expiresAt - Date.now() + 15_000);
    stream.close();
    if (told?.kind === "token_expired") {
      const late = Date.now() - token.expiresAt;
      results.latency.expiry.record(late);
      count("tokens_expired");
      if (late > EXPIRY_BOUND_MS) overBound("expiry", now() - late, now(), EXPIRY_BOUND_MS);
    } else if (!stopping) {
      failure("expiry", `told ${told?.kind ?? "nothing"}`);
    }
    await deleteToken(token.id);
  };

  // Daemon restarts, spread over the run: a stop, then a kill.
  const restarting_ = (async () => {
    for (let index = 0; index < RESTARTS; index++) {
      const at = startedAt + ((index + 1) * DURATION_MS) / (RESTARTS + 1);
      while (now() < at && !stopping) await sleep(1000);
      if (stopping) return;
      try {
        await restart(index);
      } catch (error) {
        restarting = false;
        failure("restart", `recovery failure: ${error?.stack ?? error} ${error?.cause ?? ""}`);
      }
    }
  })();

  async function restart(index) {
    {
      const before = await api("GET", "/api/v1/sessions");
      const runsBefore = new Map();
      for (const session of before) {
        const runs = await api("GET", `/api/v1/supervision/sessions/${session.id}/executions`);
        runsBefore.set(session.id, runs.length);
      }
      restarting = true;
      restarts++;
      const hard = index % 2 === 1;
      const pid = daemonInfo().pid;
      const stoppedAt = now();
      if (hard) {
        if (process.platform === "win32") execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "pipe" });
        else process.kill(pid, "SIGKILL");
        while (alive(pid)) await sleep(100);
      } else {
        cli(["stop", "--yes"]);
      }
      for (let waited = 0; alive(pid) && waited < 300; waited++) await sleep(100);
      if (alive(pid)) throw new Error("the daemon did not stop");
      const batch = expiringBatches[index];
      const lifetime = DURATION_MS / (RESTARTS + 1);
      setExpiries(batch, Date.now(), Math.min(60_000, lifetime / (batch.length + 2)));
      cli(["start"]);
      const freshOwner = await retried(browserToken);
      ownerToken.value = freshOwner;
      expiring.push(...batch.map(watchExpiry));
      const after = await call(freshOwner, "GET", "/api/v1/sessions");
      const relaunched = [];
      for (const session of after.body) {
        const runs = await call(freshOwner, "GET", `/api/v1/supervision/sessions/${session.id}/executions`);
        if (!runsBefore.has(session.id)) continue;
        if (session.status === "running" || runs.body.length !== runsBefore.get(session.id)) relaunched.push(session.id);
      }
      for (const typist of typists) typist.token = freshOwner;
      for (const session of [...sessions, ...tickers, observed]) {
        await call(freshOwner, "POST", `/api/v1/sessions/${session.id}/restart`);
      }
      results.restarts.push({
        at: elapsed(),
        kind: hard ? "kill" : "stop",
        downtimeMs: round(now() - stoppedAt),
        relaunchedByItself: relaunched.length,
      });
      if (relaunched.length > 0) {
        restarting = false;
        failure("relaunched by itself", relaunched.join(","));
      }
      ownerToken.value = freshOwner;
      for (const typist of typists) typist.pending.clear();
      await sleep(3000);
      restarting = false;
    }
  }

  const viewing = viewers.map((viewer) => viewer.run(until));
  // S-15: one session printing on its own stopped and started again every few minutes.
  const sessionCycles = (async () => {
    if (!SESSION_CYCLE_MS || tickers.length === 0) return;
    for (let round = 0; now() < until && !stopping; round++) {
      await sleep(SESSION_CYCLE_MS);
      if (restarting || stopping || now() >= until) continue;
      const generation = restarts;
      const target = tickers[round % tickers.length];
      target.cycles = (target.cycles ?? 0) + 1;
      try {
        const stopped = await call(current(), "POST", `/api/v1/sessions/${target.id}/stop`);
        if (stopped.status !== 200 && stopped.status !== 202) throw new Error(`stop ${stopped.status} ${JSON.stringify(stopped.body)}`);
        for (let waited = 0; ; waited++) {
          const state = await call(current(), "GET", `/api/v1/sessions/${target.id}`);
          if (!["running", "starting", "stopping"].includes(state.body?.status)) break;
          if (waited > 100) throw new Error(`still ${state.body?.status} 10 s after the stop`);
          await sleep(100);
        }
        const restarted = await call(current(), "POST", `/api/v1/sessions/${target.id}/restart`);
        if (restarted.status !== 200 && restarted.status !== 201) throw new Error(`restart ${restarted.status} ${JSON.stringify(restarted.body)}`);
        count("sessions_stopped_and_restarted");
      } catch (error) {
        if (restarts === generation && !restarting) failure("session stop and restart", error);
      }
    }
  })();

  await Promise.all([...typing, eventSocketLoop, ...reading, gitReading, lifecycle, ingesting, cycling, sampling, probing, restarting_, ...viewing, sessionCycles]);
  await Promise.all(expiring);
  stopping = true;
  for (const typist of typists) typist.close();
  for (const stream of background) stream.close();
  await sleep(2000);
  for (const auditor of auditors) auditor.close();
  await Promise.all([...auditing, ...following]);

  // Every event the resuming clients should have seen.
  const lost = [];
  for (const [index, auditor] of auditors.entries()) {
    const token = index === 0 ? allToken.secret : scopedToken.secret;
    const expected = [];
    let cursor = auditFrom[index];
    for (;;) {
      const page = await call(token, "GET", `${API}/events?limit=500&after_id=${cursor}`);
      if (page.status !== 200) {
        failure("audit listing", page.status);
        break;
      }
      expected.push(...page.body.events.map((event) => event.id));
      if (!page.body.more || page.body.events.length === 0) break;
      cursor = page.body.after_id;
    }
    const missing = expected.filter((id) => !auditor.ids.has(id));
    lost.push({ client: index === 0 ? "all" : "project", expected: expected.length, received: auditor.ids.size, missing: missing.length, resyncs: auditor.notices.filter((n) => n.kind === "resync_required").length });
    if (missing.length > 0) failure("events lost", `${missing.length} of ${expected.length}`);
  }
  results.lost = lost;

  // Diagnostics only (FQ-F17): what Git did while no client was connected. A session that prints has
  // its working tree's status read again now and then, at background priority, client or not.
  const gitActivity = async () => {
    const activity = await retried(() => api("GET", "/api/v1/git/activity"));
    const processes = activity.processes;
    return {
      at: elapsed(),
      running: processes?.running ?? null,
      started: processes ? { background: processes.background.started, interactive: processes.interactive.started, mutation: processes.mutation.started } : null,
    };
  };
  const gitDuringIdle = [];
  const idleEnds = Date.now() + IDLE_MS;
  while (Date.now() < idleEnds) {
    gitDuringIdle.push(await gitActivity());
    await sleep(Math.min(5_000, Math.max(0, idleEnds - Date.now())));
  }
  gitDuringIdle.push(await gitActivity());
  results.gitDuringIdle = gitDuringIdle;
  {
    const [first, last] = [gitDuringIdle[0], gitDuringIdle.at(-1)];
    const startedDuring = (kind) => (first.started && last.started ? last.started[kind] - first.started[kind] : null);
    console.log(`git during idle ${JSON.stringify({ samples: gitDuringIdle.length, mostRunning: Math.max(...gitDuringIdle.map((a) => a.running ?? 0)), startedDuring: { background: startedDuring("background"), interactive: startedDuring("interactive"), mutation: startedDuring("mutation") } })}`);
  }
  // One request lets the rate limiter forget the buckets that refilled.
  await call(allToken.secret, "GET", `${API}/info`);
  const idle = await sample("idle");
  const listed = await call(current(), "GET", "/api/v1/integration-tokens");
  const settled = await ledger.settle(listed.body, deleteToken);
  results.tokensDeletedAfterTheRun = settled.deletedAfterTheRun;
  results.tokensNeverCreated = settled.neverCreated;
  results.tokensBack = settled.cameBack;
  results.tokensNotDeleted = settled.failed;
  const tokens = await call(current(), "GET", "/api/v1/integration-tokens");
  results.tokensLeft = tokens.body.length;
  results.fixedTokens = fixedTokens.length;
  const kept = new Set(fixedTokens.map((token) => token.id));
  results.tokensLeftOver = tokens.body
    .filter((token) => !kept.has(token.id))
    .map(({ id, state, created_at, expires_at, revoked_at }) => ({ id, state, created_at, expires_at, revoked_at }));

  const integrations = idle.status.integrations;
  const held = {
    subscriptions: integrations.subscriptions,
    requestsRunning: integrations.limits.requests_running,
    rateBuckets: integrations.limits.rate_buckets,
    gitProcesses: idle.status.git.processes,
    adapterCredentials: integrations.adapter_credentials.active,
  };
  results.heldAfterIdle = held;
  // Diagnostics only: the check stays on the sample above. When Git processes are still counted
  // after the idle period, whether they end within the next minute (a refresh that was running) or
  // stay (a process that does not end), and which programs the daemon is running.
  if (held.gitProcesses > 0) {
    if (process.platform !== "win32") {
      const { pid } = daemonInfo();
      const rows = spawnSync("ps", ["-A", "-o", "pid=,ppid=,etime=,command="], { encoding: "utf8" }).stdout ?? "";
      results.gitProgramsAfterIdle = rows
        .split("\n")
        .map((row) => row.trim())
        .filter((row) => /\bgit\b/.test(row) && row.split(/\s+/)[1] === String(pid))
        .map((row) => row.slice(0, 300));
    }
    const after = [];
    for (let index = 0; index < 12; index += 1) {
      await sleep(5_000);
      const status = await retried(() => api("GET", "/api/v1/status"));
      after.push({ at: elapsed(), gitProcesses: status.git.processes });
    }
    results.gitProcessesAfterIdle = after;
    console.log(`git after idle ${JSON.stringify({ programs: results.gitProgramsAfterIdle ?? null, counts: after.map((a) => a.gitProcesses) })}`);
  }

  results.memory = {
    baselineRssMiB: mib(baseline.rss),
    idleRssMiB: mib(idle.rss),
    peakRssMiB: mib(Math.max(...results.samples.map((s) => s.rss))),
    baselineHandles: baseline.handles,
    idleHandles: idle.handles,
  };
  const harnessHeap = results.samples.map((s) => s.harness.heapUsed);
  const harnessRss = results.samples.map((s) => s.harness.rss);
  results.harnessMemory = {
    heapUsedMiB: { first: mib(harnessHeap[0]), peak: mib(Math.max(...harnessHeap)), last: mib(harnessHeap.at(-1)) },
    rssMiB: { first: mib(harnessRss[0]), peak: mib(Math.max(...harnessRss)), last: mib(harnessRss.at(-1)) },
    systemFreeMiB: { least: mib(Math.min(...results.samples.map((s) => s.systemFreeBytes))) },
  };
  // Memory is bounded when the growth of each daemon under the load levels
  // off. A leak grows with the work done, as much over the second half of a
  // daemon's life as over the first; caches and terminal histories filling up
  // grow mostly in the first half.
  const lives = [];
  let from = 0;
  for (const cut of [...results.restarts.map((restart) => restart.at), Infinity]) {
    const life = results.samples.filter((s) => s.phase !== "idle" && s.at >= from && s.at < cut);
    from = cut;
    if (life.length < 4) continue;
    const middle = (life[0].at + life.at(-1).at) / 2;
    const peak = (part) => mib(Math.max(...part.map((s) => s.rss)));
    lives.push({
      fromSeconds: life[0].at,
      toSeconds: life.at(-1).at,
      startMiB: mib(life[0].rss),
      firstHalfPeakMiB: peak(life.filter((s) => s.at <= middle)),
      secondHalfPeakMiB: peak(life.filter((s) => s.at > middle)),
    });
  }
  results.memory.lives = lives;
  const levelsOff = (life) =>
    life.secondHalfPeakMiB - life.firstHalfPeakMiB <= Math.max(4, (life.firstHalfPeakMiB - life.startMiB) / 4);
  const checks = {
    noErrors: results.counts.errors === undefined,
    noLostEvents: lost.every((client) => client.missing === 0),
    noLostEchoes: (results.counts.echoes_lost ?? 0) === 0,
    nothingRelaunched: results.restarts.every((restart) => restart.relaunchedByItself === 0),
    resourcesReleased:
      held.subscriptions === 0 && held.requestsRunning === 0 && held.rateBuckets <= 1 && held.gitProcesses === 0 && held.adapterCredentials <= 1,
    tokensBounded: results.tokensLeft === fixedTokens.length && settled.cameBack.length === 0 && settled.failed.length === 0,
    memoryBounded: lives.length > 0 && lives.every(levelsOff),
    handlesBounded: baseline.handles === null || idle.handles <= baseline.handles + 200,
  };
  results.checks = checks;

  const sessionPids = [];
  for (const session of [...sessions, ...tickers, observed]) {
    const runs = await call(current(), "GET", `/api/v1/supervision/sessions/${session.id}/executions`);
    for (const run of runs.body ?? []) if (run.process_id) sessionPids.push(run.process_id);
  }
  const daemonPid = daemonInfo().pid;
  results.daemonWarnings = daemonWarnings();
  cleanup();
  await sleep(2000);
  // The ids of runs that ended hours ago may belong to other programs by now:
  // a process of the fixture is an agent left behind, any other is listed.
  const survivors = sessionPids.filter(alive).map((pid) => ({ pid, program: programOf(pid) }));
  results.leftovers = {
    daemon: alive(daemonPid),
    processes: survivors.filter((survivor) => survivor.program === basename(fixture)).length,
    otherPrograms: survivors.filter((survivor) => survivor.program !== basename(fixture)),
  };
  checks.noLeftovers = !results.leftovers.daemon && results.leftovers.processes === 0;
}

async function sample(phase) {
  const { pid } = daemonInfo();
  const status = await retried(() => api("GET", "/api/v1/status"));
  const process_ = await processSampleAsync(pid, { handles: true });
  const database = join(home, "data", "agent-bridge.db");
  const size = (path) => (existsSync(path) ? statSync(path).size : 0);
  const entry = {
    at: elapsed(),
    phase,
    rss: process_.rss,
    privateBytes: process_.privateBytes,
    cpuMs: process_.cpuMs,
    handles: process_.handles,
    sessions: status.sessions.active,
    subscriptions: status.integrations.subscriptions,
    requestsRunning: status.integrations.limits.requests_running,
    rateBuckets: status.integrations.limits.rate_buckets,
    gitProcesses: status.git.processes,
    adapterCredentials: status.integrations.adapter_credentials.active,
    databaseBytes: size(database) + size(`${database}-wal`),
    sockets: process.platform === "linux" ? readdirSync(`/proc/${pid}/fd`).filter((fd) => {
      try {
        return readlinkSync(`/proc/${pid}/fd/${fd}`).startsWith("socket:");
      } catch {
        return false;
      }
    }).length : null,
    threads: process.platform === "linux" ? Number(/Threads:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? NaN) : null,
    machineBusy: (() => {
      const busy = busyBetween(now() - SAMPLE_MS, now());
      return busy === null ? null : round(busy * 100);
    })(),
    // The test process itself and the machine, to tell the daemon's growth from the harness's or
    // from a machine running short of memory.
    harness: (({ rss, heapUsed, external, arrayBuffers }) => ({ rss, heapUsed, external, arrayBuffers }))(process.memoryUsage()),
    harnessEventLoop: { p99Ms: round(eventLoop.percentile(99) / 1e6), maxMs: round(eventLoop.max / 1e6) },
    slowestHealthMs: PROBE_MS > 0 ? round(slowestHealth) : undefined,
    systemFreeBytes: os.freemem(),
    systemTotalBytes: os.totalmem(),
    status,
  };
  eventLoop.reset();
  slowestHealth = 0;
  results.samples.push({ ...entry, status: undefined });
  if (options.progress) appendFileSync(options.progress, `${JSON.stringify({ ...entry, status: undefined })}\n`);
  return entry;
}

try {
  await main();
} catch (error) {
  results.crashed = String(error?.stack ?? error);
  stopping = true;
  try {
    cleanup();
  } catch {
    // Already stopped.
  }
}

for (const [name, histogram] of Object.entries(results.latency)) {
  const summary = histogram.summary();
  results.latency[name] = summary && Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, round(value)]));
}
const passed = !results.crashed && results.checks && Object.values(results.checks).every(Boolean);
results.passed = Boolean(passed);
if (options.out) {
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(results, null, 2)}\n`);
}
const cpuSeconds = results.samples.length > 1 ? round((results.samples.at(-1).cpuMs - results.samples[0].cpuMs) / 1000) : null;
console.log(`${SCENARIO} ${results.passed ? "PASS" : "FAIL"} minutes=${options.minutes} platform=${results.machine.platform}-${results.machine.arch}`);
console.log(`checks ${JSON.stringify(results.checks ?? {})}`);
console.log(`counts ${JSON.stringify(results.counts)}`);
console.log(`latency ${JSON.stringify(results.latency)}`);
console.log(`memory ${JSON.stringify(results.memory ?? {})} cpu_seconds=${cpuSeconds} harness ${JSON.stringify(results.harnessMemory ?? {})}`);
console.log(`held after idle ${JSON.stringify(results.heldAfterIdle ?? {})} tokens_left=${results.tokensLeft} of ${results.fixedTokens} left_over ${JSON.stringify(results.tokensLeftOver ?? [])}`);
console.log(`tolerated during restarts ${JSON.stringify(results.tolerated)} tokens deleted after the run ${JSON.stringify(results.tokensDeletedAfterTheRun ?? [])}`);
console.log(`over bound ${JSON.stringify(results.overBound)} tokens never created ${JSON.stringify(results.tokensNeverCreated ?? [])} tokens back ${JSON.stringify(results.tokensBack ?? [])} not deleted ${JSON.stringify(results.tokensNotDeleted ?? [])}`);
console.log(`lost ${JSON.stringify(results.lost ?? [])} restarts ${JSON.stringify(results.restarts)} leftovers ${JSON.stringify(results.leftovers ?? {})} daemon_warnings ${results.daemonWarnings?.count ?? 0} harness_stalls ${JSON.stringify(results.harnessStalls)}`);
if (results.errors.length) console.log(`first errors ${JSON.stringify(results.errors.slice(0, 10))}`);
if (results.crashed) console.log(`crashed ${results.crashed}`);
process.exit(results.passed ? 0 : 1);
