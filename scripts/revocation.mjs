#!/usr/bin/env node
// FQ2-Q02: the stages of an integration token's revocation, each measured apart, and what reaches the
// token's event stream once the token is refused. For every revocation, in milliseconds from the
// moment it is asked (T0):
//
//   accepted  the last request made with the token that was let in was sent then; refused, the first
//             refused one was answered then: the daemon refused the token between the two (T2)
//   recorded  another reader of the database sees the revocation written (T3)
//   answered  the answer to the revocation, sent once it is written and announced (T1)
//   told      the token's stream receives its notice (T7); ended, its connection closes
//
// It checks that no event offered after the token was refused reaches its stream, that the token
// is refused once the revocation is answered (and after a restart), and that every stream is told.
// A notice later than the bound S-14 and S-15 hold it to is reported with what the machine and the
// test process were doing, never retried. The scenarios add a load or a condition:
//
//   quiet          nothing else
//   events         agent events offered all the time (as in every scenario but quiet, expiry, restart)
//   cpu            every processor kept busy by other processes
//   git            Git status read through the API, and Git commands, on a repository of 3,000 files
//   terminal       sessions printing thousands of lines a second
//   load           all of the above at once, with API readers and sessions created and deleted
//   database-lock  another connection holds the database's write lock from just before the request
//                  for --lock-ms
//   replay         the stream is revoked while it replays a backlog
//   slow-consumer  the stream is not read: its queue and connection are full when it is revoked
//   expiry         the token expires at the moment it is revoked
//   restart        the daemon is stopped while the revocation is made, then started again
//   failed-write   the write lock is held longer than the daemon waits for it (--lock-ms, 7000 by
//                  default here), so that recording the revocation fails; then the token is tried
//                  before and after a restart, and the revocation is made again
//   refused-write  the database refuses the revocation's write (a trigger raises an error), as a
//                  storage failure that is not a lock would; then as failed-write
//   killed         the daemon is killed (no shutdown) from 8 ms before to 30 ms after the revocation
//                  is asked, the write lock held in every other run, then started again
//   recovery       what an answer promises against an abrupt stop, in turn: a revocation answered
//                  while the write lock is held (only the pending file can record it), the daemon
//                  killed as soon as it answers; and one that nothing can record (the pending file
//                  blocked, the database refusing the write), the daemon then killed, or storage
//                  repaired and the daemon stopped; that one is made again and the daemon killed as
//                  soon as it answers. After every restart a token never revoked is checked inside
//                  and outside its scope
//
// --streams N opens N streams with each token (1 by default); every one must be told.
//
//   AGENT_BRIDGE_BIN=<agent-bridge> BRIDGE_FIXTURE_BIN=<bridge-fixture> \
//     node scripts/revocation.mjs --scenario load --runs 1000 --out revocation-load.json
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { alive, createHarness, distribution, machine, now, round, sleep } from "./harness.mjs";

const { values: options } = parseArgs({
  options: {
    scenario: { type: "string", default: "quiet" },
    runs: { type: "string", default: "100" },
    "lock-ms": { type: "string", default: "1500" },
    backlog: { type: "string", default: "3000" },
    streams: { type: "string", default: "1" },
    out: { type: "string" },
  },
});
const SCENARIO = options.scenario;
const RUNS = Number(options.runs);
const LOCK_MS = ["failed-write", "killed", "recovery"].includes(options.scenario) && options["lock-ms"] === "1500" ? 7000 : Number(options["lock-ms"]);
const BACKLOG = Number(options.backlog);
const STREAMS = Math.max(1, Number(options.streams));
const SCENARIOS = ["quiet", "events", "cpu", "git", "terminal", "load", "database-lock", "replay", "slow-consumer", "expiry", "restart", "failed-write", "refused-write", "killed", "recovery"];
if (!SCENARIOS.includes(SCENARIO)) throw new Error(`--scenario is one of ${SCENARIOS.join(", ")}`);
// The bound S-14 and S-15 hold a revocation's notice to (scripts/endurance.mjs).
const BOUND_MS = 1000;
const API = "/api/integrations/v1";
const WITH_EVENTS = !["quiet", "expiry", "restart", "failed-write", "refused-write", "killed", "recovery"].includes(SCENARIO);

const harness = createHarness("agent-bridge-revocation-");
const { bridge, fixture, home, env, cli, daemonInfo, api, browserToken, gitRepository, cleanup } = harness;
const databasePath = join(home, "data", "agent-bridge.db");
const port = () => daemonInfo().port;
let owner = null;

const results = {
  machine: machine(),
  binary: identify(bridge),
  scenario: SCENARIO,
  options: { runs: RUNS, streams: STREAMS, lockMs: ["database-lock", "failed-write", "killed", "recovery"].includes(SCENARIO) ? LOCK_MS : undefined, backlog: ["replay", "slow-consumer"].includes(SCENARIO) ? BACKLOG : undefined },
  runs: [],
  errors: [],
};
const startedAt = now();
const failure = (what, detail) => {
  if (results.errors.length < 200) results.errors.push({ at: round((now() - startedAt) / 1000), what, detail: String(detail?.stack ?? detail).slice(0, 400) });
};

// The daemon's warnings and errors, its logs going with the home at the end: the last 300, each
// without the text of the statement a slow one names.
function daemonWarnings() {
  const folder = join(home, "data", "logs");
  const lines = [];
  for (const name of existsSync(folder) ? readdirSync(folder).sort() : []) {
    for (const line of readFileSync(join(folder, name), "utf8").split("\n")) {
      if (/\b(WARN|ERROR)\b/.test(line)) lines.push(line.replace(/db\.statement="(?:[^"\\]|\\.)*"/, "db.statement=…"));
    }
  }
  return { count: lines.length, last: lines.slice(-300) };
}

function identify(path) {
  return {
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    version: execFileSync(path, ["--version"], { encoding: "utf8" }).trim(),
  };
}

// The test process's own stalls, and how busy the machine is, to read a late notice against.
const stalls = [];
let lastTick = now();
setInterval(() => {
  const late = now() - lastTick - 50;
  lastTick = now();
  if (late > 100) {
    stalls.push({ at: lastTick, ms: late });
    if (stalls.length > 10_000) stalls.shift();
  }
}, 50).unref();
const stalledBetween = (from, to) => stalls.filter((stall) => stall.at >= from && stall.at - stall.ms <= to).reduce((sum, stall) => sum + stall.ms, 0);
const loads = [];
const cpuTimes = () =>
  os.cpus().reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });
let lastCpu = cpuTimes();
setInterval(() => {
  const times = cpuTimes();
  const total = times.total - lastCpu.total;
  loads.push({ at: now(), busy: total > 0 ? 1 - (times.idle - lastCpu.idle) / total : 0 });
  lastCpu = times;
  if (loads.length > 20_000) loads.shift();
}, 1000).unref();
const busyBetween = (from, to) => {
  const seen = loads.filter((load) => load.at >= from && load.at <= to + 1000);
  return seen.length ? round((100 * seen.reduce((sum, load) => sum + load.busy, 0)) / seen.length) : null;
};

// After a restart, a kept-alive connection to the previous daemon is reset on first use: the
// request never reached the new daemon, so it is sent again, except where the outcome is measured.
async function call(token, method, path, body, { retry = true, to = port() } = {}) {
  const headers = { Authorization: `Bearer ${token}`, "Agent-Bridge-API-Version": "1.1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(`http://127.0.0.1:${to}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      break;
    } catch (error) {
      if (!retry || attempt >= 3 || !["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(error?.cause?.code)) throw error;
      await sleep(100);
    }
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, body: json };
}

async function retried(send) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (attempt >= 3 || !["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(error?.cause?.code)) throw error;
      await sleep(100);
    }
  }
}

let named = 0;
async function createToken(scopes) {
  const created = await call(owner, "POST", "/api/v1/integration-tokens", { name: `revocation ${++named}`, scopes });
  if (created.status !== 201) throw new Error(`token: ${created.status} ${JSON.stringify(created.body)}`);
  return { id: created.body.token.id, secret: created.body.secret };
}

// The key of an agent event as the stream shows it: the time its adapter gave, which this test
// makes unique so that each event it offers can be found again.
function reportedAt(value) {
  if (value === null || typeof value !== "object") return null;
  if (typeof value.reported_at === "number") return value.reported_at;
  for (const inner of Object.values(value)) {
    const found = reportedAt(inner);
    if (found !== null) return found;
  }
  return null;
}

class Stream {
  constructor(token, { after } = {}) {
    this.token = token;
    this.after = after;
    this.events = []; // { at, key, id }
    this.notices = []; // { at, kind }
    this.waiters = [];
    this.gate = null;
    this.endedAt = null;
  }

  async open() {
    this.controller = new AbortController();
    const headers = { Authorization: `Bearer ${this.token}`, "Agent-Bridge-API-Version": "1.1" };
    if (this.after) headers["Last-Event-ID"] = this.after;
    const response = await fetch(`http://127.0.0.1:${port()}${API}/events/stream`, { headers, signal: this.controller.signal });
    if (response.status !== 200) throw new Error(`stream: ${response.status} ${await response.text()}`);
    this.reading = this.read(response.body.getReader());
    if (!(await this.next(["ready"], 10_000))) throw new Error("stream: no ready notice");
  }

  pause() {
    this.gate = new Promise((release) => (this.release = release));
  }

  resume() {
    this.gate = null;
    this.release?.();
  }

  async read(reader) {
    const decoder = new TextDecoder();
    let buffer = "";
    let frame = { event: "", id: undefined, data: "" };
    try {
      for (;;) {
        if (this.gate) await this.gate;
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
      }
    } catch {
      // Aborted, or cut by a daemon that stopped.
    }
    this.endedAt = now();
    for (const waiter of this.waiters.splice(0)) waiter.done(null);
  }

  frame(frame) {
    const at = now();
    if (frame.event === "supervision_event") {
      let key = null;
      try {
        key = reportedAt(JSON.parse(frame.data).payload);
      } catch {
        key = null;
      }
      this.events.push({ at, key, id: frame.id });
    } else if (frame.event !== "heartbeat") {
      this.notices.push({ at, kind: frame.event });
    }
    for (const waiter of [...this.waiters]) {
      if (waiter.test(frame)) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.done({ at, kind: frame.event });
      }
    }
  }

  next(kinds, timeoutMs) {
    const seen = this.notices.find((notice) => kinds.includes(notice.kind));
    if (seen) return Promise.resolve(seen);
    if (this.endedAt !== null) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = { test: (frame) => kinds.includes(frame.event), done: (value) => (clearTimeout(timer), resolve(value)) };
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        resolve(null);
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  ended(timeoutMs) {
    return this.endedAt !== null ? Promise.resolve(true) : Promise.race([this.reading.then(() => true), sleep(timeoutMs).then(() => false)]);
  }

  close() {
    this.controller?.abort();
  }
}

// Agent events offered through adapter runs, each run within its rate (20 a second), each event
// keyed by the time its adapter gives, unique and close to the clock.
class Emitter {
  constructor() {
    this.sent = new Map(); // key -> when the request was sent
    this.key = Date.now();
    this.running = false;
    this.counts = {};
  }

  start(credentials) {
    this.running = true;
    this.loops = credentials.map((credential) => this.loop(credential));
  }

  async stop() {
    this.running = false;
    await Promise.all(this.loops ?? []);
  }

  async loop(credential) {
    let turn = 0;
    while (this.running) {
      const key = (this.key = Math.max(this.key + 1, Date.now()));
      this.sent.set(key, now());
      try {
        const answer = await call(credential.AGENT_BRIDGE_ADAPTER_TOKEN, "POST", `${API}/agent-events`, {
          protocol_version: "1.0", event_id: crypto.randomUUID(), source: credential.AGENT_BRIDGE_ADAPTER,
          session_id: credential.AGENT_BRIDGE_SESSION_ID, execution_id: credential.AGENT_BRIDGE_EXECUTION_ID,
          event_type: turn++ % 2 === 0 ? "turn_started" : "turn_completed", occurred_at: key, payload: {},
        });
        this.counts[answer.status] = (this.counts[answer.status] ?? 0) + 1;
      } catch (error) {
        this.counts.failed = (this.counts.failed ?? 0) + 1;
        if (this.running) failure("agent event", error);
      }
      await sleep(55);
    }
  }

  // How many events were offered after a moment, and which of those a stream received.
  after(moment, stream) {
    let offered = 0;
    for (const sentAt of this.sent.values()) if (sentAt > moment) offered++;
    const reached = stream.events.filter((event) => event.key !== null && (this.sent.get(event.key) ?? -Infinity) > moment);
    return { offered, reached: reached.length };
  }

  forget(before) {
    for (const [key, sentAt] of this.sent) if (sentAt < before) this.sent.delete(key);
  }
}

// Requests made with a token one after another, from before the revocation until one is refused.
// A request rate-limited (429) was let in: the token is checked before the rate.
function probe(secret, deadline) {
  let warm;
  const warmed = new Promise((resolve) => (warm = resolve));
  const done = (async () => {
    let accepted = null;
    let count = 0;
    while (now() < deadline) {
      const sent = now();
      let answer;
      try {
        answer = await call(secret, "GET", `${API}/info`);
      } catch (error) {
        return { accepted, refused: null, failed: String(error?.cause?.code ?? error), count };
      } finally {
        if (++count === 3) warm();
      }
      if (answer.status === 401) {
        warm();
        return { accepted, refused: now(), code: answer.body?.error?.code, count };
      }
      accepted = sent;
    }
    warm();
    return { accepted, refused: null, count };
  })();
  return { warmed, done };
}

// When another reader of the database first sees the revocation: read at every turn of the event
// loop for the first 50 ms (a timer waits about 15 ms at least on Windows), then every millisecond.
let observer = null;
function openObserver() {
  observer?.close();
  observer = new DatabaseSync(databasePath, { readOnly: true });
  observer.exec("PRAGMA busy_timeout = 100");
  observer.revokedAt = observer.prepare("SELECT revoked_at FROM integration_tokens WHERE id = ?");
}
async function recordedAt(id, deadline) {
  const from = now();
  while (now() < deadline) {
    try {
      if (observer.revokedAt.get(id)?.revoked_at != null) return now();
    } catch {
      // Busy for a moment: read again.
    }
    await (now() - from < 50 ? new Promise(setImmediate) : sleep(1));
  }
  return null;
}

// Waits for the adapter runs' credentials, which the fixture writes into each run's folder.
async function readCredential(file, previous) {
  for (let attempt = 0; attempt < 150; attempt++) {
    try {
      const values = JSON.parse(readFileSync(file, "utf8"));
      if (values.AGENT_BRIDGE_EXECUTION_ID && values.AGENT_BRIDGE_EXECUTION_ID !== previous) return values;
    } catch {
      // Not written yet.
    }
    await sleep(200);
  }
  throw new Error(`no credential in ${file}`);
}

// Loads that run beside the revocations.
const children = [];
const loops = [];
let loading = true;

function busyProcessors(count) {
  for (let index = 0; index < count; index++) {
    children.push(spawn(process.execPath, ["-e", "for (;;) {}"], { stdio: "ignore" }));
  }
}

function bigRepository() {
  const path = join(home, "big");
  mkdirSync(path);
  const git = (...args) => execFileSync("git", ["-c", "user.name=Revocation", "-c", "user.email=revocation@agent-bridge.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { stdio: "pipe" });
  git("init", "--quiet");
  for (let commit = 0; commit < 10; commit++) {
    for (let index = 0; index < 300; index++) {
      const folder = join(path, `d${index % 30}`);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `f${index}.txt`), `${commit} ${index} ${"x".repeat(200)}\n`);
    }
    git("add", ".");
    git("commit", "--quiet", "-m", `commit ${commit}`);
  }
  // Some changes left in the working tree, so that every status has work to do.
  for (let index = 0; index < 300; index += 7) writeFileSync(join(path, `d${index % 30}`, `f${index}.txt`), "changed\n");
  return path;
}

async function gitLoad(project, path) {
  const trees = (await api("GET", `/api/v1/projects/${project.id}/worktrees`)).worktrees;
  for (let reader = 0; reader < 3; reader++) {
    const token = await createToken(["worktrees:read", "git:status:read"]);
    loops.push((async () => {
      while (loading) {
        await call(token.secret, "GET", `${API}/worktrees/${trees[0].id}/status`).catch((error) => failure("git reader", error));
        await sleep(25);
      }
    })());
  }
  loops.push((async () => {
    while (loading) {
      await new Promise((resolve) => {
        const git = spawn("git", ["-C", path, "log", "-p", "-5", "--stat"], { stdio: "ignore" });
        git.on("exit", resolve);
        git.on("error", resolve);
      });
    }
  })());
}

async function terminalLoad(project) {
  await api("POST", "/api/v1/agents", { id: "ticker", name: "ticker", command: fixture, args: ["ticker", "100", "20", "0", "0"] });
  for (let index = 0; index < 4; index++) {
    await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "ticker", cols: 120, rows: 40 });
  }
}

async function readerLoad(project) {
  for (let reader = 0; reader < 4; reader++) {
    const token = await createToken(["projects:read", "sessions:read", "events:read"]);
    const paths = [`${API}/projects`, `${API}/sessions`, `${API}/events?limit=50`, `${API}/projects/${project.id}`];
    loops.push((async () => {
      for (let turn = 0; loading; turn++) {
        await call(token.secret, "GET", paths[turn % paths.length]).catch((error) => failure("reader", error));
        await sleep(30);
      }
    })());
  }
  await api("POST", "/api/v1/agents", { id: "short", name: "short", command: fixture, args: ["exit", "0"] });
  loops.push((async () => {
    while (loading) {
      try {
        const session = await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "short", cols: 80, rows: 24 });
        await sleep(1500);
        await api("DELETE", `/api/v1/sessions/${session.id}`);
      } catch (error) {
        failure("session cycle", error);
      }
      await sleep(500);
    }
  })());
}

// One revocation, measured. `prepare` runs once the stream is open, `asking` just before the
// request (and may return what to do once it is sent).
async function revokeOnce(index, { token: given, stream: streamOptions, prepare, asking, expiresAt } = {}) {
  const token = given ?? (await createToken(["events:read"]));
  const stream = new Stream(token.secret, streamOptions);
  await stream.open();
  const others = [];
  for (let count = 1; count < STREAMS; count++) {
    const other = new Stream(token.secret);
    await other.open();
    others.push(other);
  }
  const extra = (await prepare?.(stream, token)) ?? {};
  const prober = probe(token.secret, now() + 30_000);
  await prober.warmed;
  const lock = await asking?.();
  const asked = now();
  const recording = recordedAt(token.id, asked + 30_000 + (lock ? LOCK_MS : 0));
  let answer;
  try {
    answer = await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`);
  } catch (error) {
    answer = { status: null, error: String(error?.cause?.code ?? error) };
  }
  const answered = now();
  await lock?.released;
  extra.afterAnswer?.(answered);
  const told = await stream.next(["token_revoked", "token_expired", "shutdown", "resync_required"], 30_000);
  const othersTold = await Promise.all(others.map((other) => other.next(["token_revoked", "token_expired", "shutdown", "resync_required"], 30_000)));
  const probed = await prober.done;
  const recorded = await recording;
  // Events go on being offered after the refusal, so that any that reached the stream would show.
  if (WITH_EVENTS && probed.refused !== null) await sleep(Math.max(0, probed.refused + 300 - now()));
  const ended = await stream.ended(5_000);
  const after = await call(token.secret, "GET", `${API}/info`);
  const leak = WITH_EVENTS && probed.refused !== null ? emitter.after(probed.refused, stream) : null;
  const from = (moment) => (moment === null || moment === undefined ? null : round(moment - asked));
  const run = {
    run: index,
    answer: answer.status ?? answer.error,
    acceptedMs: from(probed.accepted),
    refusedMs: from(probed.refused),
    refusedCode: probed.code,
    probes: probed.count,
    recordedMs: from(recorded),
    answeredMs: from(answered),
    toldMs: from(told?.at),
    told: told?.kind ?? null,
    endedMs: ended ? from(stream.endedAt) : null,
    afterwards: after.status === 401 ? after.body?.error?.code : after.status,
    eventsAfterRefusal: leak?.offered,
    reachedAfterRefusal: leak?.reached,
    receivedAfterAsked: stream.events.filter((event) => event.at > asked).length,
    ...extra.record,
  };
  if (others.length) {
    run.streamsTold = 1 + othersTold.filter(Boolean).length - (told ? 0 : 1);
    run.lastToldMs = othersTold.some((other) => !other) || !told ? null : from(Math.max(told.at, ...othersTold.map((other) => other.at)));
    for (const other of others) other.close();
  }
  if (expiresAt !== undefined) run.expiryMs = from(expiresAt);
  if (lock) run.lockReleasedMs = from(lock.releasedAt);
  const late = run.toldMs === null || run.toldMs > BOUND_MS || (others.length > 0 && (run.lastToldMs === null || run.lastToldMs > BOUND_MS));
  if (late) {
    run.stalledMs = round(stalledBetween(asked, told?.at ?? now()));
    run.machineBusy = busyBetween(asked, told?.at ?? now());
  }
  stream.close();
  await call(owner, "DELETE", `/api/v1/integration-tokens/${token.id}`).catch((error) => failure("delete", error));
  results.runs.push(run);
  return run;
}

// The database refuses to record revocations until allowed again, as a storage failure that is
// not a lock would: the daemon must not wait for it, and must not retry it as if it were busy.
function refuseRevocations() {
  const writer = new DatabaseSync(databasePath);
  writer.exec("PRAGMA busy_timeout = 10000");
  writer.exec("CREATE TRIGGER refuse_revocation BEFORE UPDATE OF revoked_at ON integration_tokens BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END");
  return {
    released: Promise.resolve(),
    allow: () => {
      writer.exec("DROP TRIGGER refuse_revocation");
      writer.close();
    },
  };
}

// The revocation while the daemon is killed: whatever its answer, a revocation answered as done
// must hold after the restart, and the database must agree with what the daemon then does.
async function kills() {
  for (let index = 0; index < RUNS; index++) {
    try {
      const token = await createToken(["events:read"]);
      const stream = new Stream(token.secret);
      await stream.open();
      const { pid, port: to } = daemonInfo();
      const locked = index % 2 === 1;
      const lock = locked ? await writeLock()() : null;
      const offset = Math.random() * 38 - 8;
      const kill = () => {
        try {
          process.kill(pid, "SIGKILL");
        } catch (error) {
          failure(`kill ${index}`, error);
        }
      };
      if (offset < 0) {
        kill();
        await sleep(-offset);
      } else setTimeout(kill, offset);
      const asked = now();
      let answer;
      try {
        answer = (await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`, undefined, { retry: false, to })).status;
      } catch (error) {
        answer = String(error?.cause?.code ?? error?.cause?.message ?? error.message);
      }
      const answeredMs = round(now() - asked);
      while (alive(pid)) await sleep(20);
      stream.close();
      if (lock) {
        // The holder outlives the daemon; let it go before the next start.
        await lock.released;
      }
      cli(["start"]);
      owner = await retried(browserToken);
      openObserver();
      const after = await call(token.secret, "GET", `${API}/info`);
      const row = observer.prepare("SELECT revoked_at FROM integration_tokens WHERE id = ?").get(token.id);
      results.runs.push({
        run: index,
        locked,
        offsetMs: round(offset),
        answer,
        answeredMs,
        afterRestart: after.status === 401 ? after.body?.error?.code : after.status,
        recorded: row?.revoked_at != null,
      });
      await call(owner, "DELETE", `/api/v1/integration-tokens/${token.id}`);
    } catch (error) {
      failure(`killed ${index}`, error);
    }
  }
}

// Holds the database's write lock from just before the request for LOCK_MS.
function writeLock() {
  const locker = new DatabaseSync(databasePath);
  locker.exec("PRAGMA busy_timeout = 10000");
  return async () => {
    locker.exec("BEGIN IMMEDIATE");
    const lock = {};
    lock.released = sleep(LOCK_MS).then(() => {
      locker.exec("COMMIT");
      lock.releasedAt = now();
      locker.close();
    });
    return lock;
  };
}

const emitter = new Emitter();

async function main() {
  cli(["start"]);
  owner = await browserToken();
  openObserver();
  const repo = gitRepository();
  const project = await api("POST", "/api/v1/projects", { path: repo });
  // Built before anything is in flight: it holds the test process for many seconds.
  const big = SCENARIO === "git" || SCENARIO === "load" ? bigRepository() : null;

  if (WITH_EVENTS) {
    await api("POST", "/api/v1/integrations", {
      manifest_version: 1, id: "revocation-adapter", name: "Revocation adapter", version: "1.0.0",
      type: "adapter", agent: "Fixture", protocol_version: "1.0",
      permissions: ["agent-events:write"], capabilities: ["turn_started", "turn_completed"],
    });
    await api("POST", "/api/v1/integrations/revocation-adapter/enable", { confirm: true });
    await api("POST", "/api/v1/agents", {
      id: "observed", name: "observed", command: fixture, adapter: "revocation-adapter",
      args: ["write-env", "adapter-env.json", "AGENT_BRIDGE_URL", "AGENT_BRIDGE_ADAPTER_TOKEN", "AGENT_BRIDGE_ADAPTER", "AGENT_BRIDGE_SESSION_ID", "AGENT_BRIDGE_EXECUTION_ID"],
    });
    const credentials = [];
    for (let index = 0; index < 3; index++) {
      const path = join(home, `tree-${index}`);
      execFileSync("git", ["-C", repo, "worktree", "add", "--quiet", "-b", `revocation-${index}`, path], { stdio: "pipe" });
      const tree = await api("POST", `/api/v1/projects/${project.id}/worktrees/import`, { path });
      await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "observed", worktree_id: tree.id, cols: 80, rows: 24 });
      credentials.push(await readCredential(join(path, "adapter-env.json")));
    }
    emitter.start(credentials);
  }
  const cores = os.availableParallelism();
  if (SCENARIO === "cpu") busyProcessors(cores);
  if (SCENARIO === "load") busyProcessors(Math.max(1, Math.floor(cores / 2)));
  if (big) await gitLoad(await api("POST", "/api/v1/projects", { path: big }), big);
  if (SCENARIO === "terminal" || SCENARIO === "load") await terminalLoad(project);
  if (SCENARIO === "load") await readerLoad(project);

  // A backlog for the replays: events offered before any stream opens, the first one's id kept.
  let first = null;
  if (SCENARIO === "replay" || SCENARIO === "slow-consumer") {
    const watcher = await createToken(["events:read"]);
    const watch = new Stream(watcher.secret);
    await watch.open();
    while (watch.events.length < BACKLOG) await sleep(500);
    first = watch.events[0].id;
    watch.close();
  }

  if (SCENARIO === "expiry") return expiries(project);
  if (SCENARIO === "restart") return restarts();
  if (SCENARIO === "failed-write" || SCENARIO === "refused-write") return failedWrites();
  if (SCENARIO === "killed") return kills();
  if (SCENARIO === "recovery") return recoveries();
  for (let index = 0; index < RUNS; index++) {
    try {
      if (SCENARIO === "database-lock") await revokeOnce(index, { asking: writeLock() });
      else if (SCENARIO === "replay") {
        await revokeOnce(index, {
          stream: { after: first },
          prepare: async (stream) => {
            while (stream.events.length < 100 && stream.endedAt === null) await sleep(1);
            return { record: { replayedBeforeAsked: stream.events.length } };
          },
        });
      } else if (SCENARIO === "slow-consumer") {
        await revokeOnce(index, {
          stream: { after: first },
          prepare: async (stream) => {
            stream.pause();
            // Long enough for the connection and the queue to fill.
            await sleep(1500);
            const status = await api("GET", "/api/v1/status");
            const record = { subscriptionsBefore: status.integrations.subscriptions, receivedBeforePause: stream.events.length };
            return {
              record,
              afterAnswer: (answered) => {
                const released = (async () => {
                  const from = now();
                  while (now() - from < 10_000) {
                    const status = await api("GET", "/api/v1/status");
                    if (status.integrations.subscriptions < record.subscriptionsBefore) return round(now() - from);
                    await sleep(10);
                  }
                  return null;
                })();
                record.releasing = released;
                setTimeout(() => {
                  record.resumedAfterAnswerMs = round(now() - answered);
                  stream.resume();
                }, 2000);
              },
            };
          },
        });
        const run = results.runs.at(-1);
        run.subscriptionReleasedMsAfterAnswer = await run.releasing;
        delete run.releasing;
        // The client reads nothing for two seconds after the answer: its notice is timed from then.
        if (run.toldMs !== null) run.toldAfterResumeMs = round(run.toldMs - run.answeredMs - run.resumedAfterAnswerMs);
      } else await revokeOnce(index);
    } catch (error) {
      failure(`run ${index}`, error);
    }
    if (index % 50 === 49) {
      emitter.forget(now() - 60_000);
      console.log(`${index + 1} of ${RUNS}`);
    }
  }
}

// Tokens that expire at the moment they are revoked, a batch per daemon life: the API gives whole
// days, so each batch's expiry is written while the daemon is stopped, as S-14 does.
async function expiries() {
  const BATCH = 25;
  for (let start = 0; start < RUNS; start += BATCH) {
    const tokens = [];
    for (let index = start; index < Math.min(RUNS, start + BATCH); index++) tokens.push(await createToken(["events:read"]));
    const pid = daemonInfo().pid;
    cli(["stop", "--yes"]);
    while (alive(pid)) await sleep(100);
    const firstExpiry = Date.now() + 20_000;
    const writer = new DatabaseSync(databasePath);
    const update = writer.prepare("UPDATE integration_tokens SET expires_at = ? WHERE id = ?");
    tokens.forEach((token, index) => {
      token.expiresAt = firstExpiry + index * 1500;
      update.run(token.expiresAt, token.id);
    });
    writer.close();
    cli(["start"]);
    owner = await retried(browserToken);
    openObserver();
    for (const [offset, token] of tokens.entries()) {
      try {
        // The revocation lands from 150 ms before to 150 ms after the token's expiry.
        const expiresAt = now() + (token.expiresAt - Date.now());
        await revokeOnce(start + offset, {
          token,
          expiresAt,
          prepare: async () => {
            const target = expiresAt + (Math.random() * 300 - 150);
            await sleep(Math.max(0, target - now() - 30));
          },
        }).catch((error) => failure(`expiry ${start + offset}`, error));
      } finally {
        await call(owner, "DELETE", `/api/v1/integration-tokens/${token.id}`).catch(() => {});
      }
    }
  }
}

// The revocation made while the daemon stops: whatever its answer, the token must afterwards be
// refused if the answer said it was revoked, and the database must agree with the daemon.
async function restarts() {
  for (let index = 0; index < RUNS; index++) {
    try {
      const token = await createToken(["events:read"]);
      const stream = new Stream(token.secret);
      await stream.open();
      const { pid, port: to } = daemonInfo();
      // The revocation is sent from 8 ms before the stop command is started to 8 ms after, so that
      // both orders happen, and both requests at once.
      const offset = Math.random() * 16 - 8;
      let stopping;
      const stop = () => (stopping = new Promise((resolve) => spawn(bridge, ["stop", "--yes"], { env, stdio: "ignore" }).on("exit", resolve)));
      if (offset >= 0) {
        stop();
        await sleep(offset);
      } else setTimeout(stop, -offset);
      const asked = now();
      let answer;
      try {
        answer = (await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`, undefined, { retry: false, to })).status;
      } catch (error) {
        answer = String(error?.cause?.code ?? error?.cause?.message ?? error.message);
      }
      while (!stopping) await sleep(5);
      const told = await stream.next(["token_revoked", "shutdown"], 15_000);
      await stopping;
      while (alive(pid)) await sleep(50);
      cli(["start"]);
      owner = await retried(browserToken);
      openObserver();
      const after = await call(token.secret, "GET", `${API}/info`);
      const row = observer.prepare("SELECT revoked_at FROM integration_tokens WHERE id = ?").get(token.id);
      results.runs.push({
        run: index,
        offsetMs: round(offset),
        answer,
        told: told?.kind ?? null,
        toldMs: told ? round(told.at - asked) : null,
        afterRestart: after.status === 401 ? after.body?.error?.code : after.status,
        recorded: row?.revoked_at != null,
      });
      await call(owner, "DELETE", `/api/v1/integration-tokens/${token.id}`);
    } catch (error) {
      failure(`restart ${index}`, error);
    }
  }
}

// A revocation the daemon could not record: what it answers, whether the token is refused while the
// daemon runs, after a restart, and once the revocation is made again.
async function failedWrites() {
  const info = async (secret) => {
    const answer = await call(secret, "GET", `${API}/info`);
    return answer.status === 401 ? answer.body?.error?.code : answer.status;
  };
  for (let index = 0; index < RUNS; index++) {
    try {
      const token = await createToken(["events:read"]);
      const stream = new Stream(token.secret);
      await stream.open();
      const lock = SCENARIO === "failed-write" ? await writeLock()() : refuseRevocations();
      const asked = now();
      const answer = await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`);
      const answeredMs = round(now() - asked);
      const told = await stream.next(["token_revoked", "shutdown"], 3_000);
      await lock.released;
      const run = {
        run: index,
        answer: answer.status,
        answerCode: answer.body?.error?.code ?? null,
        answeredMs,
        told: told?.kind ?? null,
        toldMs: told ? round(told.at - asked) : null,
        whileRunning: await info(token.secret),
        recordedWhileRunning: observer.revokedAt.get(token.id)?.revoked_at != null,
        pendingWhileRunning: (await api("GET", "/api/v1/status")).storage?.revocations_pending ?? null,
      };
      const { pid } = daemonInfo();
      cli(["stop", "--yes"]);
      while (alive(pid)) await sleep(50);
      lock.allow?.();
      cli(["start"]);
      owner = await retried(browserToken);
      openObserver();
      run.afterRestart = await info(token.secret);
      run.recordedAfterRestart = observer.revokedAt.get(token.id)?.revoked_at != null;
      run.again = (await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`)).status;
      run.afterAgain = await info(token.secret);
      run.recordedAfterAgain = observer.revokedAt.get(token.id)?.revoked_at != null;
      results.runs.push(run);
      stream.close();
      await call(owner, "DELETE", `/api/v1/integration-tokens/${token.id}`);
    } catch (error) {
      failure(`failed write ${index}`, error);
    }
  }
}

// FQ2-F02 before publication: a revocation answered `200` holds after the daemon is killed, one
// answered `503 revocation_not_saved` is not kept, as the answer says (SECURITY-INVARIANTS R3 to
// R5), and neither changes what another token may do.
async function recoveries() {
  const pendingFile = join(home, "data", "revocations.pending");
  const bystander = await createToken(["projects:read"]);
  const info = async (secret) => {
    const answer = await call(secret, "GET", `${API}/info`);
    return answer.status === 401 ? answer.body?.error?.code : answer.status;
  };
  const access = async () => {
    const inside = await call(bystander.secret, "GET", `${API}/projects`);
    const outside = await call(bystander.secret, "GET", `${API}/sessions`);
    return { inside: inside.status, outside: outside.status === 403 ? outside.body?.error?.code : outside.status };
  };
  const listed = async (id) => (await api("GET", "/api/v1/integration-tokens")).find((token) => token.id === id)?.state ?? null;
  const recorded = async (id, waitMs) => (await recordedAt(id, now() + waitMs)) !== null;
  const killNow = async () => {
    const { pid } = daemonInfo();
    process.kill(pid, "SIGKILL");
    while (alive(pid)) await sleep(20);
  };
  const stopNow = async () => {
    const { pid } = daemonInfo();
    cli(["stop", "--yes"]);
    while (alive(pid)) await sleep(50);
  };
  const startAgain = async () => {
    cli(["start"]);
    owner = await retried(browserToken);
    openObserver();
  };
  const pendingCount = async () => (await api("GET", "/api/v1/status")).storage?.revocations_pending ?? null;
  for (let index = 0; index < RUNS; index++) {
    const kind = index % 2 === 0 ? "durable" : index % 4 === 1 ? "unsaved-killed" : "unsaved-repaired";
    let blocked = false;
    let refusal = null;
    const unblock = () => {
      if (blocked) rmSync(pendingFile, { recursive: true, force: true });
      blocked = false;
      refusal?.allow();
      refusal = null;
    };
    try {
      const token = await createToken(["events:read"]);
      const stream = new Stream(token.secret);
      await stream.open();
      const run = { run: index, kind };
      if (kind === "durable") {
        const lock = await writeLock()();
        const asked = now();
        const answer = await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`);
        run.answer = answer.status;
        run.answerCode = answer.body?.error?.code ?? null;
        run.answeredMs = round(now() - asked);
        await killNow();
        const told = await stream.next(["token_revoked", "shutdown"], 500);
        run.told = told?.kind ?? null;
        run.toldMs = told ? round(told.at - asked) : null;
        stream.close();
        await lock.released;
        await startAgain();
      } else {
        // The file holds nothing the database lacks before it is blocked.
        for (let wait = 0; wait < 100 && (await pendingCount()) !== 0; wait++) await sleep(100);
        if ((await pendingCount()) !== 0) throw new Error("the pending file is not empty");
        rmSync(pendingFile, { force: true });
        mkdirSync(pendingFile);
        blocked = true;
        refusal = refuseRevocations();
        const asked = now();
        const answer = await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`);
        run.answer = answer.status;
        run.answerCode = answer.body?.error?.code ?? null;
        run.answerSaysRestart = /restart/.test(answer.body?.error?.message ?? "");
        run.answeredMs = round(now() - asked);
        const told = await stream.next(["token_revoked", "shutdown"], 3_000);
        run.told = told?.kind ?? null;
        run.toldMs = told ? round(told.at - asked) : null;
        stream.close();
        run.whileRunning = await info(token.secret);
        run.listedWhileRunning = await listed(token.id);
        run.recordedWhileRunning = await recorded(token.id, 0);
        run.pendingWhileRunning = await pendingCount();
        run.accessWhileRunning = await access();
        if (kind === "unsaved-killed") {
          await killNow();
          unblock();
        } else {
          unblock();
          await sleep(1000);
          run.recordedOnceRepaired = await recorded(token.id, 0);
          await stopNow();
        }
        await startAgain();
      }
      run.afterRestart = await info(token.secret);
      run.recordedAfterRestart = await recorded(token.id, run.afterRestart === "token_revoked" ? 5_000 : 0);
      run.listedAfterRestart = await listed(token.id);
      run.accessAfterRestart = await access();
      if (kind !== "durable") {
        // Made again once storage works, the daemon killed as soon as it answers.
        const again = await call(owner, "POST", `/api/v1/integration-tokens/${token.id}/revoke`);
        run.again = again.status;
        await killNow();
        await startAgain();
        run.afterAgain = await info(token.secret);
        run.recordedAfterAgain = await recorded(token.id, 5_000);
        run.accessAfterAgain = await access();
      }
      results.runs.push(run);
      await call(owner, "DELETE", `/api/v1/integration-tokens/${token.id}`);
    } catch (error) {
      failure(`recovery ${index}`, error);
      unblock();
      if (!alive(daemonInfo().pid)) await startAgain().catch((again) => failure(`recovery ${index} start`, again));
    }
  }
}

try {
  await main();
} catch (error) {
  results.crashed = String(error?.stack ?? error);
} finally {
  loading = false;
  await emitter.stop();
  for (const child of children) child.kill();
  await Promise.race([Promise.all(loops), sleep(10_000)]);
  observer?.close();
  results.daemonWarnings = daemonWarnings();
  try {
    cleanup();
  } catch (error) {
    failure("cleanup", error);
  }
}

const runs = results.runs;
const values = (name) => runs.map((run) => run[name]).filter((value) => typeof value === "number");
results.stages = Object.fromEntries(
  ["acceptedMs", "refusedMs", "recordedMs", "answeredMs", "toldMs", "endedMs"].map((name) => {
    const seen = values(name);
    return [name, seen.length ? Object.fromEntries(Object.entries(distribution(seen)).map(([key, value]) => [key, round(value)])) : null];
  }),
);
results.told = runs.reduce((counts, run) => ((counts[run.told ?? "nothing"] = (counts[run.told ?? "nothing"] ?? 0) + 1), counts), {});
const overBound = (run) => {
  // The client of slow-consumer reads nothing for two seconds after the answer, on purpose.
  const told = SCENARIO === "slow-consumer" ? run.toldAfterResumeMs : run.toldMs;
  return told === null || told === undefined || told > BOUND_MS || (STREAMS > 1 && (run.lastToldMs === null || run.lastToldMs > BOUND_MS));
};
const timed = !["restart", "killed", "expiry", "recovery"].includes(SCENARIO);
results.overBound = timed ? runs.filter(overBound).length : null;
results.eventsAfterRefusal = values("eventsAfterRefusal").reduce((sum, value) => sum + value, 0);
results.reachedAfterRefusal = values("reachedAfterRefusal").reduce((sum, value) => sum + value, 0);
results.emitter = WITH_EVENTS ? emitter.counts : undefined;
// What must hold whatever the timing: nothing offered after the refusal reaches the stream; once
// the revocation is answered as done, the token is refused (after a restart too); every stream is told.
const answeredRevoked = (run) => run.answer === 200;
results.checks = {
  completed: !results.crashed && runs.length === RUNS,
  nothingAfterRefusal: results.reachedAfterRefusal === 0,
  refusedOnceAnswered: runs.filter(answeredRevoked).every((run) => (run.afterwards ?? run.afterRestart) === "token_revoked" || (SCENARIO === "expiry" && run.afterwards === "token_expired")),
  // A stream of a daemon killed as soon as it answered may lose its notice with the connection.
  everyStreamTold: runs.every((run) => (run.told !== null && (STREAMS === 1 || run.streamsTold === STREAMS)) || (["restart", "killed", "failed-write", "refused-write"].includes(SCENARIO) && run.answer !== 200) || SCENARIO === "killed" || run.kind === "durable"),
  noErrors: results.errors.length === 0,
};
// The bound S-14 and S-15 hold every notice to, a check since v1.0.0-rc.4 (FQ2-F01).
if (timed) results.checks.withinBound = results.overBound === 0;
// A revocation answered as failed may be lost on a restart; one made again must hold.
if (SCENARIO === "failed-write" || SCENARIO === "refused-write") {
  results.checks.refusedOnceMadeAgain = runs.every((run) => run.again !== 200 || (run.afterAgain === "token_revoked" && run.recordedAfterAgain));
  // Whatever the answer, a restart must not change whether the token is accepted.
  results.checks.sameAfterRestart = runs.every((run) => run.whileRunning === run.afterRestart);
  // A revocation answered as done is in the database once the daemon has started again.
  results.checks.recordedAfterRestart = runs.every((run) => run.answer !== 200 || run.recordedAfterRestart);
}
if (SCENARIO === "recovery") {
  const durable = runs.filter((run) => run.kind === "durable");
  const unsaved = runs.filter((run) => run.kind !== "durable");
  results.checks.everyKind = durable.length > 0 && unsaved.some((run) => run.kind === "unsaved-killed") && (RUNS < 4 || unsaved.some((run) => run.kind === "unsaved-repaired"));
  // Only the pending file could record it: answered as done, then held across the kill (R3, R4).
  results.checks.durableAnsweredAndHeld = durable.every((run) => run.answer === 200 && run.afterRestart === "token_revoked" && run.recordedAfterRestart);
  // Nothing could record it: the answer says so, never success (R5).
  results.checks.unsavedSaidSo = unsaved.every((run) => run.answer === 503 && run.answerCode === "revocation_not_saved" && run.answerSaysRestart && run.pendingWhileRunning === 0 && !run.recordedWhileRunning);
  // Refused while the daemon runs, its streams told within the bound (R1, R2, R5).
  results.checks.unsavedRefusedWhileRunning = unsaved.every((run) => run.whileRunning === "token_revoked" && run.told === "token_revoked" && run.toldMs <= BOUND_MS);
  // As the answer said: not kept by a restart, whether the daemon was killed or stopped (R5).
  results.checks.unsavedAsAnswered = unsaved.every((run) => run.afterRestart === 200 && !run.recordedAfterRestart && run.listedAfterRestart === "active");
  // Made again once storage works: answered as done, then held across a kill (R5, R3).
  results.checks.madeAgainAndHeld = unsaved.every((run) => run.again === 200 && run.afterAgain === "token_revoked" && run.recordedAfterAgain);
  // After every restart, the daemon and its database agree.
  results.checks.databaseAgrees = runs.every((run) => (run.afterRestart === "token_revoked") === run.recordedAfterRestart);
  // A token never revoked keeps exactly its access throughout.
  const unchanged = (seen) => seen === undefined || (seen.inside === 200 && seen.outside === "insufficient_scope");
  results.checks.othersUnaffected = runs.every((run) => unchanged(run.accessWhileRunning) && unchanged(run.accessAfterRestart) && unchanged(run.accessAfterAgain));
}
if (SCENARIO === "restart" || SCENARIO === "killed") results.checks.databaseAgrees = runs.every((run) => run.recorded === (run.afterRestart === "token_revoked"));
results.passed = Object.values(results.checks).every(Boolean);
if (options.out) {
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(results, null, 2)}\n`);
}
console.log(`revocation ${SCENARIO} ${results.passed ? "PASS" : "FAIL"} runs=${runs.length} platform=${results.machine.platform}-${results.machine.arch} binary=${results.binary.version} ${results.binary.sha256.slice(0, 12)}`);
console.log(`checks ${JSON.stringify(results.checks)}`);
console.log(`stages ${JSON.stringify(results.stages)}`);
console.log(`daemon_warnings ${results.daemonWarnings?.count ?? 0}`);
console.log(`told ${JSON.stringify(results.told)} over_bound=${results.overBound} events_after_refusal=${results.eventsAfterRefusal} reached=${results.reachedAfterRefusal}`);
if (results.errors.length) console.log(`first errors ${JSON.stringify(results.errors.slice(0, 5))}`);
if (results.crashed) console.log(`crashed ${results.crashed}`);
process.exit(results.passed ? 0 : 1);
