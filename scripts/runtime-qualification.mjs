#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { resizeKeepingHistory } from "../web/src/features/terminals/sink.ts";
import {
  alive,
  createHarness,
  freePort,
  machine,
  mib,
  now,
  percentile,
  processSample,
  root,
  round,
  sleep,
} from "./harness.mjs";

const require = createRequire(join(root, "web", "package.json"));
const { Terminal } = require("@xterm/headless");
const { Unicode11Addon } = require("@xterm/addon-unicode11");

const SCENARIOS = [
  "S-01",
  "S-02",
  "S-03",
  "S-04",
  "S-05",
  "S-06",
  "S-07",
  "S-08",
  "S-09",
  "S-10",
  "S-11",
  "S-12",
  "S-13",
];
const KINDS = ["ascii", "unicode", "ansi", "long", "cursor", "nonewline", "alt"];
const { values: options } = parseArgs({
  options: {
    scenarios: { type: "string", default: SCENARIOS.join(",") },
    loads: { type: "string", default: "1000,10000,100000" },
    kinds: { type: "string", default: KINDS.join(",") },
    profile: { type: "string", default: "release" },
    "memory-bound-mb": { type: "string", default: "128" },
    cycles: { type: "string", default: "5" },
    record: { type: "boolean", default: false },
    out: { type: "string" },
  },
});
const selected = options.scenarios.split(",").map((value) => value.trim());
const loads = options.loads.split(",").map(Number);
const kinds = options.kinds.split(",").map((value) => value.trim());
const heaviest = Math.max(...loads);
const MEMORY_BOUND = Number(options["memory-bound-mb"]) * 1024 * 1024;
const HISTORY_BYTES = 8 * 1024 * 1024;
const FLOW_HIGH = 8 * 1024 * 1024;
const FLOW_LOW = 1024 * 1024;
const COLS = 100;
const ROWS = 30;
const CYCLE_SESSIONS = 8;
const CYCLE_HANDLE_SLACK = 8;
// Tokio keeps an idle blocking thread for 10 seconds; samples wait until those have exited.
const SETTLED_MS = 12_000;
// ConPTY repaints the screen after a resize, at times after the program has finished.
const QUIET_MS = 1000;

const LONG_TAIL = "0123456789abcdefghijklmnopqrstuvwxyz".repeat(8);
const PAYLOAD = {
  ascii: "the quick brown fox jumps over the lazy dog",
  unicode: "é漢字🙂 Ωμέγα ✓ ok",
  ansi: "colour plain",
  long: LONG_TAIL,
  cursor: "100% done",
};

const harness = createHarness("agent-bridge-qualification-", { profile: options.profile });
const { api, daemonInfo } = harness;
let token = "";
let project = null;
let daemonPid = 0;
const profiles = new Set();
const agentPids = [];

function budget(count) {
  return 60_000 + count * 0.3;
}

async function until(predicate, what, timeout, interval = 25) {
  const deadline = now() + timeout;
  while (!(await predicate())) {
    if (now() > deadline) throw new Error(`timed out after ${Math.round(timeout)} ms waiting for ${what}`);
    await sleep(interval);
  }
}

function residentBytes(pid) {
  if (process.platform === "linux") {
    return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) * 1024;
  }
  if (process.platform === "win32") {
    const row = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
    return Number(row.trim().split('","').at(-1).replace(/\D/g, "")) * 1024;
  }
  return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) * 1024;
}

class RawSocket {
  constructor(path) {
    const { port } = daemonInfo();
    this.buffer = Buffer.alloc(0);
    this.upgraded = false;
    this.fragments = null;
    this.closing = false;
    this.closed = false;
    this.onframe = () => undefined;
    this.socket = connect({ host: "127.0.0.1", port });
    this.ready = new Promise((resolve, reject) => {
      this.accept = resolve;
      this.refuse = reject;
    });
    this.socket.on("connect", () => {
      this.socket.setNoDelay(true);
      this.socket.write(
        [
          `GET ${path} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
          "Sec-WebSocket-Version: 13",
          `Sec-WebSocket-Protocol: agent-bridge.v1, auth.${token}`,
          "",
          "",
        ].join("\r\n"),
      );
    });
    this.socket.on("data", (chunk) => this.receive(chunk));
    this.socket.on("error", (error) => this.refuse(error));
    this.socket.on("close", () => {
      this.closed = true;
      clearInterval(this.heartbeat);
      this.refuse(new Error("the socket closed before the upgrade"));
    });
  }

  receive(chunk) {
    this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (!this.upgraded) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = this.buffer.subarray(0, end).toString("latin1");
      this.buffer = this.buffer.subarray(end + 4);
      if (!head.startsWith("HTTP/1.1 101")) {
        this.refuse(new Error(`upgrade refused: ${head.split("\r\n")[0]}`));
        this.socket.destroy();
        return;
      }
      this.upgraded = true;
      // Like the web interface, a client speaks at least every 10 s so the daemon keeps it attached.
      this.heartbeat = setInterval(() => this.send(1, '{"type":"ping"}'), 10_000);
      this.accept();
    }
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      let length = this.buffer[1] & 0x7f;
      let start = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        start = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        start = 10;
      }
      if (this.buffer.length < start + length) return;
      const payload = this.buffer.subarray(start, start + length);
      this.buffer = this.buffer.subarray(start + length);
      const opcode = first & 0x0f;
      const fin = (first & 0x80) !== 0;
      if (opcode === 0) {
        this.fragments.parts.push(payload);
        if (fin) {
          const { opcode: original, parts } = this.fragments;
          this.fragments = null;
          this.onframe(original, Buffer.concat(parts));
        }
      } else if (opcode === 8) {
        this.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : null;
        if (!this.closing) this.send(8, payload.subarray(0, 2));
        this.closing = true;
        this.socket.end();
      } else if (opcode === 9) {
        this.send(10, payload);
      } else if (opcode === 1 || opcode === 2) {
        if (fin) this.onframe(opcode, payload);
        else this.fragments = { opcode, parts: [payload] };
      }
    }
  }

  send(opcode, data) {
    if (this.closed || this.socket.destroyed || !this.socket.writable) return;
    const payload = Buffer.from(data);
    const mask = randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | payload.length;
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    header[0] = 0x80 | opcode;
    for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index & 3];
    this.socket.write(Buffer.concat([header, mask, payload]));
  }
}

function headlessTerminal(cols, rows, scrollback) {
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  return term;
}

function normalize(lines) {
  const out = lines.map((line) => line.trimEnd());
  while (out.length > 0 && out.at(-1) === "") out.pop();
  return out;
}

class TerminalClient {
  constructor(sessionId, { mirror = true, record = false } = {}) {
    this.sessionId = sessionId;
    this.stream = record ? [] : null;
    this.messages = [];
    this.controller = false;
    this.snapshots = 0;
    this.frames = 0;
    this.received = 0;
    this.next = null;
    this.gaps = 0;
    this.tail = "";
    this.decoder = new TextDecoder();
    this.queue = [];
    this.busy = false;
    this.pending = 0;
    this.flowPaused = false;
    this.held = false;
    this.term = mirror ? headlessTerminal(COLS, ROWS, record ? 10_000 : 1000) : null;
    this.socket = new RawSocket(`/ws/v1/sessions/${sessionId}`);
    this.socket.onframe = (opcode, payload) => {
      if (opcode === 1) this.message(JSON.parse(payload.toString("utf8")));
      else this.frame(payload);
    };
  }

  async open() {
    await this.socket.ready;
    await until(() => this.snapshots > 0, "the first snapshot", 30_000);
    return this;
  }

  message(value) {
    this.messages.push(value);
    if (value.type === "attached" || value.type === "control") this.controller = value.controller;
    if (value.type === "resize") this.enqueue({ kind: "resize", cols: value.cols, rows: value.rows });
  }

  frame(payload) {
    this.frames += 1;
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    if (payload[0] === 1) {
      const offset = Number(view.getBigUint64(1));
      const data = payload.subarray(9);
      if (this.next !== null && offset !== this.next) this.gaps += 1;
      this.next = offset + data.length;
      this.received += data.length;
      const text = this.decoder.decode(data, { stream: true });
      this.tail = (this.tail + text).slice(-8192);
      this.stream?.push(text);
      this.enqueue({ kind: "data", data });
    } else if (payload[0] === 2) {
      this.snapshots += 1;
      this.next = Number(view.getBigUint64(1));
      const cols = view.getUint16(9);
      const rows = view.getUint16(11);
      const data = payload.subarray(13);
      this.decoder = new TextDecoder();
      this.tail = this.decoder.decode(data, { stream: true }).slice(-8192);
      this.enqueue({ kind: "reset", cols, rows });
      this.enqueue({ kind: "data", data });
    }
  }

  enqueue(item) {
    if (!this.term) return;
    if (item.kind === "data") {
      this.pending += item.data.length;
      if (this.pending > FLOW_HIGH && !this.flowPaused) {
        this.flowPaused = true;
        this.socket.socket.pause();
      }
    }
    this.queue.push(item);
    if (!this.busy) this.drain();
  }

  drain() {
    this.busy = true;
    const item = this.queue.shift();
    if (!item) {
      this.busy = false;
      return;
    }
    if (item.kind === "reset") {
      this.term.reset();
      this.term.resize(item.cols, item.rows);
      this.drain();
    } else if (item.kind === "resize") {
      resizeKeepingHistory(this.term, item.cols, item.rows);
      this.term.write("", () => this.drain());
    } else {
      const parts = [item.data];
      while (this.queue[0]?.kind === "data") parts.push(this.queue.shift().data);
      const data = parts.length === 1 ? parts[0] : Buffer.concat(parts);
      this.term.write(data, () => {
        this.pending -= data.length;
        if (this.flowPaused && this.pending < FLOW_LOW) {
          this.flowPaused = false;
          if (!this.held) this.socket.socket.resume();
        }
        this.drain();
      });
    }
  }

  async settled() {
    await until(() => !this.busy && this.queue.length === 0, "the mirror to catch up", 120_000);
  }

  async screen() {
    await this.settled();
    const buffer = this.term.buffer.active;
    const lines = [];
    const last = buffer.baseY + this.term.rows;
    for (let y = buffer.baseY; y < last; y += 1) {
      const line = buffer.getLine(y);
      if (!line) break;
      const continues = y + 1 < last && buffer.getLine(y + 1)?.isWrapped;
      const text = line.translateToString(!continues);
      if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return normalize(lines);
  }

  seen(text) {
    return this.tail.includes(text) || this.rendered().includes(text);
  }

  mirroredLines(kind) {
    const found = new Set();
    if (!this.term) return found;
    const buffer = this.term.buffer.active;
    const pattern = new RegExp(`^${kind} (\\d{7})`);
    for (let y = 0; y < buffer.length; y += 1) {
      const match = pattern.exec(buffer.getLine(y)?.translateToString(true) ?? "");
      if (match) found.add(Number(match[1]));
    }
    return found;
  }

  streamed() {
    return this.stream ? this.stream.join("") : "";
  }

  rendered() {
    if (!this.term) return "";
    const buffer = this.term.buffer.active;
    const lines = [];
    for (let y = Math.max(0, buffer.length - this.term.rows * 2); y < buffer.length; y += 1) {
      lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
    }
    return lines.join("\n");
  }

  async waitFor(text, timeout) {
    try {
      await until(() => this.seen(text), JSON.stringify(text), timeout);
    } catch (error) {
      throw new Error(`${error.message}; client ${this.describe()}`);
    }
  }

  describe() {
    return JSON.stringify({
      frames: this.frames,
      received: this.received,
      snapshots: this.snapshots,
      next: this.next,
      gaps: this.gaps,
      pending: this.pending,
      queued: this.queue.length,
      busy: this.busy,
      held: this.held,
      flowPaused: this.flowPaused,
      closed: this.socket.closed,
      closeCode: this.socket.closeCode ?? null,
      tailEnd: this.tail.slice(-120),
    });
  }

  send(value) {
    this.socket.send(1, JSON.stringify(value));
  }

  type(text) {
    this.socket.send(2, Buffer.from(text, "utf8"));
  }

  hold() {
    this.held = true;
    this.socket.socket.pause();
  }

  release() {
    this.held = false;
    if (!this.flowPaused) this.socket.socket.resume();
  }

  close() {
    this.socket.send(8, Buffer.from([0x03, 0xe8]));
    this.socket.closing = true;
  }

  drop() {
    this.socket.socket.destroy();
  }
}

async function exported(id, scope) {
  const { port } = daemonInfo();
  const response = await fetch(
    `http://127.0.0.1:${port}/api/v1/sessions/${id}/export?format=text&scope=${scope}`,
    {
      headers: { Authorization: `Bearer ${daemonInfo().token}` },
    },
  );
  if (!response.ok) throw new Error(`export failed: ${response.status}`);
  return {
    lines: (await response.text()).split("\n"),
    truncated: response.headers.get("x-agent-bridge-truncated") === "true",
  };
}

async function visible(id) {
  return normalize((await exported(id, "visible")).lines);
}

function checkHistory(kind, count, lines, truncated) {
  const problems = [];
  const done = `${kind} DONE ${count}`;
  if (!lines.includes(done)) problems.push(`"${done}" is missing`);
  if (kind === "alt") {
    if (lines.some((line) => line.includes(" alternate")))
      problems.push("alternate screen lines reached the history");
    if (!lines.includes(`${kind} WAITING`))
      problems.push("the line written before the alternate screen is missing");
    return { retained: null, first: null, problems };
  }
  const indices = [];
  if (kind === "nonewline") {
    const start = lines.indexOf(`${kind} WAITING`);
    const end = lines.indexOf(done);
    const entries = lines
      .slice(start + 1, end < 0 ? lines.length : end)
      .join("")
      .split(";");
    entries.pop();
    const pattern = new RegExp(`^${kind} (\\d{7})$`);
    for (const [position, entry] of entries.entries()) {
      const match = pattern.exec(entry);
      if (match) indices.push(Number(match[1]));
      else if (!(position === 0 && truncated))
        problems.push(`unexpected text ${JSON.stringify(entry.slice(0, 40))}`);
    }
  } else {
    const pattern = new RegExp(`^${kind} (\\d{7}) (.*)$`);
    for (const line of lines) {
      const match = pattern.exec(line);
      if (!match) continue;
      if (match[2] !== PAYLOAD[kind]) {
        problems.push(`line ${match[1]} reads ${JSON.stringify(match[2].slice(0, 60))}`);
        continue;
      }
      indices.push(Number(match[1]));
    }
  }
  for (let position = 1; position < indices.length; position += 1) {
    if (indices[position] !== indices[position - 1] + 1) {
      problems.push(`line ${indices[position]} follows line ${indices[position - 1]}`);
    }
  }
  if (indices.at(-1) !== count) problems.push(`the last line is ${indices.at(-1)}, not ${count}`);
  if (!truncated && indices[0] !== 1)
    problems.push(`the history starts at line ${indices[0]} without being truncated`);
  if (indices.length < Math.min(count, 500)) problems.push(`only ${indices.length} lines are kept`);
  return { retained: indices.length, first: indices[0] ?? null, problems: problems.slice(0, 10) };
}

function compareScreens(label, actual, expected) {
  if (actual.length === expected.length && actual.every((line, index) => line === expected[index])) return [];
  const row = actual.findIndex((line, index) => line !== expected[index]);
  const at = row < 0 ? Math.min(actual.length, expected.length) : row;
  return [
    `${label} differs from the daemon at row ${at}: ${JSON.stringify(actual[at] ?? null)} instead of ${JSON.stringify(expected[at] ?? null)} (${actual.length} and ${expected.length} rows)`,
  ];
}

async function profile(kind, count) {
  const id = `q-${kind}-${count}`;
  if (!profiles.has(id)) {
    await api("POST", "/api/v1/agents", {
      id,
      name: `Qualification ${kind} ${count}`,
      command: harness.fixture,
      args: ["stream", String(count), kind, kind],
    });
    profiles.add(id);
  }
  return id;
}

async function start(kind, count, opened) {
  const session = await api("POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: await profile(kind, count),
    name: `${kind} ${count}`,
    cols: COLS,
    rows: ROWS,
  });
  opened.push(session);
  agentPids.push(session.process_id);
  return session;
}

function fixtureRunning(pid) {
  if (!pid || !alive(pid)) return false;
  const listed =
    process.platform === "win32"
      ? spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" })
      : spawnSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" });
  if (listed.error) return true;
  const name = basename(harness.fixture)
    .replace(/\.exe$/i, "")
    .toLowerCase();
  return listed.stdout.toLowerCase().includes(name);
}

async function finish(opened, clients, problems) {
  for (const client of clients) if (!client.socket.closed) client.drop();
  for (const session of opened) {
    await api("POST", `/api/v1/sessions/${session.id}/stop`).catch(() => undefined);
    await api("DELETE", `/api/v1/sessions/${session.id}`).catch(() => undefined);
  }
  await sleep(300);
  for (const session of opened) {
    if (fixtureRunning(session.process_id)) {
      problems.push(`the agent of ${session.name} (pid ${session.process_id}) is still running after stop`);
    }
  }
}

function memoryWatch() {
  const before = residentBytes(daemonPid);
  let peak = before;
  const timer = setInterval(
    () => {
      peak = Math.max(peak, residentBytes(daemonPid));
    },
    process.platform === "win32" ? 1000 : 250,
  );
  return () => {
    clearInterval(timer);
    const after = residentBytes(daemonPid);
    return { before, after, peak: Math.max(peak, after) };
  };
}

async function diagnostics(id) {
  return api("GET", `/api/v1/sessions/${id}/diagnostics`);
}

async function begin(client, kind) {
  await client.waitFor(`${kind} WAITING`, 30_000);
  client.type("\r");
  return now();
}

async function quiet(id) {
  let offset = -1;
  let since = now();
  await until(
    async () => {
      const current = (await diagnostics(id)).terminal.end_offset;
      if (current !== offset) {
        offset = current;
        since = now();
      }
      return now() - since >= QUIET_MS;
    },
    `${QUIET_MS} ms without output`,
    15_000,
    100,
  );
  return offset;
}

async function verify(session, kind, count, clients, problems) {
  const checkedAt = await quiet(session.id);
  const history = await exported(session.id, "all");
  const checked = checkHistory(kind, count, history.lines, history.truncated);
  problems.push(...checked.problems);
  const screen = await visible(session.id);
  for (const [label, client] of clients) {
    if (client.gaps > 0) problems.push(`${label} received ${client.gaps} output frames out of sequence`);
    problems.push(...compareScreens(`the screen of ${label}`, await client.screen(), screen));
  }
  const late = await new TerminalClient(session.id).open();
  const lateScreen = await late.screen();
  const lateProblems = compareScreens("a client attached afterwards", lateScreen, screen);
  if (lateProblems.length > 0) {
    const printed = (await diagnostics(session.id)).terminal.end_offset - checkedAt;
    const matches = compareScreens("", lateScreen, await visible(session.id)).length === 0;
    lateProblems[0] += `; the terminal printed ${printed} bytes during the check, and the daemon's screen ${matches ? "now matches" : "still differs from"} the late client`;
  }
  problems.push(...lateProblems);
  late.close();
  return { retained: checked.retained, firstRetained: checked.first, truncated: history.truncated };
}

function traceGaps(client, kind, problems, metrics) {
  const gaps = problems.map((problem) => /^line (\d+) follows line (\d+)$/.exec(problem)).filter(Boolean);
  if (gaps.length === 0) return;
  const stream = client.streamed();
  const mirrored = client.mirroredLines(kind);
  metrics.cursorHomes = stream.split("\x1b[H").length - 1;
  metrics.missingLines = 0;
  metrics.missingButStreamed = 0;
  metrics.alsoMissingInMirror = 0;
  for (const [, next, previous] of gaps) {
    for (let index = Number(previous) + 1; index < Number(next); index += 1) {
      metrics.missingLines += 1;
      if (stream.includes(`${kind} ${String(index).padStart(7, "0")}`)) metrics.missingButStreamed += 1;
      if (!mirrored.has(index)) metrics.alsoMissingInMirror += 1;
    }
  }
  // Lines the program sent and then overwrote itself are missing from any emulator's history.
  if (
    metrics.missingButStreamed === metrics.missingLines &&
    metrics.alsoMissingInMirror === metrics.missingLines
  ) {
    metrics.overwrittenByStream = metrics.missingLines;
    for (const [problem] of gaps) problems.splice(problems.indexOf(problem), 1);
  }
}

async function burst(kind, count, { id, name, prepare, during, after, record = options.record }) {
  const problems = [];
  const metrics = { kind, lines: count };
  const opened = [];
  const clients = [];
  const watch = memoryWatch();
  let session = null;
  try {
    session = await start(kind, count, opened);
    const main = await new TerminalClient(session.id, { record }).open();
    clients.push(main);
    const tracked = [["the client that started the output", main]];
    if (prepare) await prepare({ session, main, clients, tracked, problems, metrics });
    const started = await begin(main, kind);
    const done = `${kind} DONE ${count}`;
    if (during) await during({ session, main, clients, tracked, problems, metrics, started, done });
    else await main.waitFor(done, budget(count));
    metrics.ms = round(now() - started);
    const diag = await diagnostics(session.id);
    metrics.bytes = diag.pty.bytes;
    metrics.linesPerSecond = Math.round(count / (metrics.ms / 1000));
    metrics.mibPerSecond = round(diag.pty.bytes / 1024 ** 2 / (metrics.ms / 1000));
    metrics.resyncs = diag.transport.resyncs;
    metrics.snapshots = diag.terminal.snapshots;
    if (diag.terminal.history_bytes > HISTORY_BYTES)
      problems.push(`the history holds ${diag.terminal.history_bytes} bytes`);
    if (diag.terminal.end_offset - diag.terminal.retained_from > diag.terminal.replay_bytes) {
      problems.push("the replay buffer outgrew its limit");
    }
    Object.assign(metrics, await verify(session, kind, count, tracked, problems));
    if (record) traceGaps(main, kind, problems, metrics);
    if (after) await after({ session, main, clients, problems, metrics, diag });
  } catch (error) {
    problems.push(String(error.message ?? error));
    if (session) {
      const diag = await diagnostics(session.id).catch(() => null);
      if (diag) problems.push(`daemon ${JSON.stringify({ pty: diag.pty, transport: diag.transport })}`);
    }
  } finally {
    await finish(opened, clients, problems);
    const memory = watch();
    metrics.rssBeforeMiB = mib(memory.before);
    metrics.rssPeakMiB = mib(memory.peak);
    metrics.rssAfterMiB = mib(memory.after);
  }
  return { id, name, ok: problems.length === 0, problems, metrics };
}

async function singleBurst() {
  const results = [];
  for (const kind of kinds) {
    for (const count of loads) {
      results.push(await burst(kind, count, { id: "S-01", name: `single burst, ${kind}, ${count} lines` }));
    }
  }
  return results;
}

async function concurrentBursts() {
  const problems = [];
  const metrics = { sessions: 4, lines: heaviest };
  const opened = [];
  const clients = [];
  const watch = memoryWatch();
  const chosen = ["ascii", "unicode", "ansi", "long"];
  try {
    const sessions = [];
    for (const kind of chosen) sessions.push({ kind, session: await start(kind, heaviest, opened) });
    for (const entry of sessions) {
      entry.client = await new TerminalClient(entry.session.id).open();
      clients.push(entry.client);
      await entry.client.waitFor(`${entry.kind} WAITING`, 30_000);
    }
    const started = now();
    for (const entry of sessions) entry.client.type("\r");
    await Promise.all(
      sessions.map(async (entry) => {
        await entry.client.waitFor(`${entry.kind} DONE ${heaviest}`, budget(heaviest) * 2);
        entry.ms = round(now() - started);
      }),
    );
    metrics.ms = round(now() - started);
    metrics.perSession = Object.fromEntries(sessions.map((entry) => [entry.kind, entry.ms]));
    for (const entry of sessions) {
      const checked = await verify(
        entry.session,
        entry.kind,
        heaviest,
        [[`the ${entry.kind} client`, entry.client]],
        problems,
      );
      metrics[`${entry.kind}Retained`] = checked.retained;
    }
  } catch (error) {
    problems.push(String(error.message ?? error));
  } finally {
    await finish(opened, clients, problems);
    const memory = watch();
    metrics.rssPeakMiB = mib(memory.peak);
  }
  return [
    {
      id: "S-02",
      name: `four concurrent bursts, ${heaviest} lines each`,
      ok: problems.length === 0,
      problems,
      metrics,
    },
  ];
}

async function unread(id) {
  return (await api("GET", `/api/v1/sessions/${id}`)).unread;
}

// A session's state carries the flag as last announced, at most 250 ms after
// it changed, so output that has just ended may not be reported unread yet.
async function announcedUnread(id, what, problems) {
  await until(() => unread(id), what, 1000).catch((error) => problems.push(error.message));
}

async function hiddenView() {
  return [
    await burst("ansi", heaviest, {
      id: "S-03",
      name: `burst while the only view is hidden, ${heaviest} lines`,
      prepare: async ({ main }) => {
        main.send({ type: "visibility", visible: false });
        await sleep(300);
      },
      after: async ({ session, main, problems }) => {
        await announcedUnread(session.id, "output written while hidden to be unread", problems);
        main.send({ type: "visibility", visible: true });
        await until(async () => !(await unread(session.id)), "the output to be seen", 5000, 100).catch(
          (error) => problems.push(error.message),
        );
      },
    }),
  ];
}

function lineBytes(kind) {
  return kind.length + 1 + 7 + 1 + (PAYLOAD[kind]?.length ?? 10) + 2;
}

async function reloadDuringOutput() {
  return [
    await burst("ascii", heaviest, {
      id: "S-04",
      name: `reload in the middle of ${heaviest} lines`,
      during: async ({ session, main, clients, tracked, metrics, done }) => {
        const threshold = Math.floor(heaviest * lineBytes("ascii") * 0.3);
        await until(
          () => main.received >= threshold || main.seen(done),
          "a third of the output",
          budget(heaviest),
        );
        metrics.reloadedAfterBytes = main.received;
        metrics.reloadedBeforeEnd = !main.seen(done);
        main.drop();
        tracked.splice(0, tracked.length);
        const reloaded = await new TerminalClient(session.id).open();
        clients.push(reloaded);
        tracked.push(["the reloaded client", reloaded]);
        await reloaded.waitFor(done, budget(heaviest));
      },
    }),
  ];
}

async function slowClient() {
  let reference = null;
  return [
    await burst("ascii", heaviest, {
      id: "S-05",
      name: `a client that stops reading during ${heaviest} lines`,
      during: async ({ session, main, clients, tracked, problems, metrics, started, done }) => {
        main.hold();
        const reader = await new TerminalClient(session.id).open();
        clients.push(reader);
        tracked.push(["a client that kept reading", reader]);
        await reader.waitFor(done, budget(heaviest));
        reference = now() - started;
        metrics.readerMs = round(reference);
        const diag = await diagnostics(session.id);
        if (diag.transport.clients !== 2)
          problems.push(`${diag.transport.clients} clients are attached, not 2`);
        main.release();
        await main.waitFor(done, budget(heaviest));
        await until(
          async () => main.snapshots > 1 || main.received + 1 >= diag.pty.bytes,
          "the stalled client to catch up",
          30_000,
        );
        metrics.stalledSnapshots = main.snapshots;
      },
    }),
  ];
}

async function disconnected() {
  return [
    await burst("ascii", heaviest, {
      id: "S-06",
      name: `${heaviest} lines with no client attached`,
      during: async ({ session, main, clients, tracked, problems, done }) => {
        main.close();
        tracked.splice(0, tracked.length);
        await until(
          async () => (await diagnostics(session.id)).transport.clients === 0,
          "the client to leave",
          10_000,
          100,
        );
        await until(
          async () => (await visible(session.id)).includes(done),
          "the output to end",
          budget(heaviest),
          250,
        );
        await announcedUnread(session.id, "output written with no client to be unread", problems);
        const returning = await new TerminalClient(session.id).open();
        clients.push(returning);
        tracked.push(["a client that came back", returning]);
      },
    }),
  ];
}

async function reconnectStorm() {
  return [
    await burst("ascii", heaviest, {
      id: "S-07",
      name: `40 clients connecting and leaving during ${heaviest} lines`,
      during: async ({ session, main, problems, metrics, done }) => {
        let attached = 0;
        for (let round = 0; round < 8; round += 1) {
          const batch = await Promise.all(
            Array.from({ length: 5 }, () => new TerminalClient(session.id, { mirror: false }).open()),
          );
          attached += batch.length;
          batch.forEach((client, index) => (index % 2 === 0 ? client.close() : client.drop()));
        }
        metrics.stormClients = attached;
        await main.waitFor(done, budget(heaviest));
        await until(
          async () => (await diagnostics(session.id)).transport.clients === 1,
          "the storm clients to be released",
          10_000,
          100,
        ).catch((error) => problems.push(error.message));
        if (!main.controller) problems.push("the first client lost control to clients that came and went");
      },
    }),
  ];
}

async function resizeUnderLoad() {
  const sizes = [
    [120, 40],
    [80, 24],
    [132, 43],
    [90, 28],
  ];
  return [
    await burst("ascii", heaviest, {
      id: "S-08",
      name: `20 resizes during ${heaviest} lines`,
      record: true,
      during: async ({ session, main, problems, metrics, done }) => {
        for (let step = 0; step < 20 && !main.seen(done); step += 1) {
          const [cols, rows] = sizes[step % sizes.length];
          main.send({ type: "resize", cols, rows });
          await sleep(50);
        }
        main.send({ type: "resize", cols: COLS, rows: ROWS });
        await main.waitFor(done, budget(heaviest));
        await until(
          async () => {
            const live = (await api("GET", `/api/v1/sessions/${session.id}`)).live;
            return live?.cols === COLS && live?.rows === ROWS;
          },
          "the final size",
          10_000,
          100,
        ).catch((error) => problems.push(error.message));
        metrics.resizeMessages = main.messages.filter((message) => message.type === "resize").length;
      },
    }),
  ];
}

async function resourceCycles(rounds) {
  const problems = [];
  const handles = [];
  const rss = [];
  const ids = new Set();
  for (let round = 0; round < rounds; round += 1) {
    const opened = [];
    const clients = [];
    try {
      for (let index = 0; index < CYCLE_SESSIONS; index += 1) {
        const session = await start("ascii", 1000, opened);
        ids.add(session.id);
        const main = await new TerminalClient(session.id).open();
        const watcher = await new TerminalClient(session.id, { mirror: false }).open();
        clients.push(main, watcher);
        await begin(main, "ascii");
        await main.waitFor("ascii DONE 1000", budget(1000));
        main.close();
        watcher.drop();
      }
    } catch (error) {
      problems.push(String(error.message ?? error));
    } finally {
      await finish(opened, clients, problems);
    }
    await sleep(SETTLED_MS);
    const sample = processSample(daemonPid, { handles: true });
    handles.push(sample.handles);
    rss.push(mib(sample.rss));
  }
  const left = (await api("GET", "/api/v1/sessions")).filter((session) => ids.has(session.id));
  if (left.length > 0) problems.push(`${left.length} deleted sessions are still listed`);
  if (handles.length > 2 && handles.every((value) => value !== null)) {
    const growth = handles.at(-1) - handles[1];
    if (growth > CYCLE_HANDLE_SLACK) {
      problems.push(`the daemon gained ${growth} handles after the first round: ${handles.join(" -> ")}`);
    }
  }
  return {
    id: "cycles",
    name: `${rounds} rounds of ${CYCLE_SESSIONS} sessions started, watched and deleted`,
    ok: problems.length === 0,
    problems,
    metrics: { handles: handles.join(">"), rssMiB: rss.join(">") },
    settledHandles: handles[0] ?? null,
  };
}

async function inputUnderLoad() {
  return [
    await burst("ascii", heaviest, {
      id: "S-09",
      name: `20 lines typed during ${heaviest} lines`,
      during: async ({ main, done }) => {
        for (let index = 0; index < 20; index += 1) {
          main.type(`probe-${index}\r`);
          await sleep(20);
        }
        await main.waitFor(done, budget(heaviest));
        await main.waitFor("LINE probe-19", 30_000);
      },
      after: async ({ session, problems }) => {
        const lines = (await exported(session.id, "all")).lines;
        const echoed = lines.filter((line) => /^LINE probe-\d+$/.test(line)).map((line) => line.slice(5));
        const expected = Array.from({ length: 20 }, (_, index) => `probe-${index}`);
        if (echoed.join(",") !== expected.join(",")) {
          problems.push(`the agent read ${JSON.stringify(echoed)} instead of each line once, in order`);
        }
      },
    }),
  ].map((result) => ({
    ...result,
    problems: result.problems.filter((problem) => !/^line \d+ (reads|follows)|^the last line/.test(problem)),
  }));
}

async function boundedMemory() {
  const result = await burst("ascii", heaviest, {
    id: "S-10",
    name: `memory while ${heaviest} lines go through one session`,
  });
  const growth = (result.metrics.rssPeakMiB - result.metrics.rssBeforeMiB) * 1024 * 1024;
  result.metrics.rssGrowthMiB = round(growth / 1024 ** 2);
  if (growth > MEMORY_BOUND) {
    result.problems.push(
      `the daemon grew by ${result.metrics.rssGrowthMiB} MiB, over ${mib(MEMORY_BOUND)} MiB`,
    );
    result.ok = false;
  }
  return [result];
}

function commitMany(repo, files) {
  for (let index = 0; index < files; index++) {
    const dir = join(repo, "src", `part-${index % 50}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `file-${index}.txt`), `line ${index}\n`.repeat(20));
  }
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Agent Bridge Qualification",
        "-c",
        "user.email=qualification@agent-bridge.invalid",
        "-c",
        "commit.gpgsign=false",
        "-C",
        repo,
        ...args,
      ],
      { stdio: "pipe" },
    );
  git("add", ".");
  git("commit", "--quiet", "-m", `${files} files`);
  writeFileSync(join(repo, "README.md"), "changed while a terminal prints\n".repeat(200));
}

let gitPrepared = false;

// Set by the measurement workflow when a counting copy of the fixture stands in
// for Git on PATH; each line of the file is one Git process the daemon started.
function countedGitProcesses() {
  const file = process.env.AGENT_BRIDGE_GIT_COUNT;
  if (!file) return null;
  const by = {};
  let total = 0;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  for (const name of text.split("\n").filter(Boolean)) {
    by[name] = (by[name] ?? 0) + 1;
    total++;
  }
  return { total, by };
}

async function gitActivity() {
  try {
    return await api("GET", "/api/v1/git/activity");
  } catch {
    return null;
  }
}

async function gitDuringOutput() {
  if (!gitPrepared) commitMany(project.path, 2000);
  gitPrepared = true;
  const listed = await api("GET", `/api/v1/projects/${project.id}/worktrees`);
  const worktree = listed.worktrees[0].id;
  const reads = [
    `/api/v1/worktrees/${worktree}/status?refresh=true`,
    `/api/v1/worktrees/${worktree}/diff?path=README.md`,
    `/api/v1/worktrees/${worktree}/history?limit=50`,
    `/api/v1/repositories/${listed.repository.id}/branches`,
  ];
  const quietRun = await burst("ascii", heaviest, {
    id: "S-11",
    name: `${heaviest} lines without Git reads`,
  });
  const loaded = await burst("ascii", heaviest, {
    id: "S-11",
    name: `${heaviest} lines while three clients read Git`,
    during: async ({ main, problems, metrics, done }) => {
      const latencies = [];
      let running = true;
      const processesBefore = countedGitProcesses();
      const activityBefore = await gitActivity();
      const reader = async (offset) => {
        for (let turn = offset; running; turn++) {
          const started = now();
          try {
            await api("GET", reads[turn % reads.length]);
            latencies.push(now() - started);
          } catch (error) {
            problems.push(`a Git read failed: ${error.message}`);
            running = false;
          }
        }
      };
      const readers = [0, 1, 2].map(reader);
      try {
        await main.waitFor(done, budget(heaviest));
      } finally {
        running = false;
        await Promise.all(readers);
      }
      metrics.gitReads = latencies.length;
      metrics.gitReadP95Ms = latencies.length > 0 ? round(percentile(latencies, 95)) : null;
      metrics.gitReadP50Ms = latencies.length > 0 ? round(percentile(latencies, 50)) : null;
      const processesAfter = countedGitProcesses();
      if (processesBefore !== null && processesAfter !== null) {
        metrics.gitProcessesCounted = processesAfter.total - processesBefore.total;
        metrics.gitProcessesPerRead =
          latencies.length > 0 ? round(metrics.gitProcessesCounted / latencies.length, 3) : null;
        metrics.gitSubcommands = Object.fromEntries(
          Object.entries(processesAfter.by).map(([name, count]) => [
            name,
            count - (processesBefore.by[name] ?? 0),
          ]),
        );
      }
      const activityAfter = await gitActivity();
      if (activityBefore && activityAfter) {
        const delta = (path) =>
          path.reduce((value, key) => value[key], activityAfter) -
          path.reduce((value, key) => value[key], activityBefore);
        metrics.gitProcessesReported = ["background", "interactive", "mutation"]
          .map((kind) => delta(["processes", kind, "started"]))
          .reduce((sum, value) => sum + value, 0);
        metrics.readRequests = delta(["reads", "requests"]);
        metrics.readsComputed = delta(["reads", "computed"]);
        metrics.readsShared = delta(["reads", "shared"]);
        metrics.readsCached = delta(["reads", "cached"]);
        metrics.readsFailed = delta(["reads", "failed"]);
        metrics.cacheHitRate =
          metrics.readRequests > 0
            ? round((metrics.readsShared + metrics.readsCached) / metrics.readRequests, 3)
            : null;
        metrics.interactiveWaitMs = delta(["processes", "interactive", "waited_ms"]);
        metrics.longestInteractiveWaitMs = activityAfter.processes.interactive.longest_wait_ms;
      }
      if (latencies.length === 0) problems.push("no Git read finished while the terminal printed");
    },
  });
  loaded.metrics.withoutGitMs = quietRun.metrics.ms;
  if (quietRun.ok && loaded.metrics.ms > quietRun.metrics.ms * 3 + 5000) {
    loaded.problems.push(
      `the output took ${loaded.metrics.ms} ms while Git was read, ${quietRun.metrics.ms} ms without`,
    );
  }
  return [quietRun, loaded];
}

// Three clients read what the Supervision view and the Activity view read,
// without pause, so resources are sampled every two seconds and the event
// journal is read while a terminal prints. Returns a function that stops them.
function superviseWhileRunning(session, problems, metrics) {
  let running = true;
  let after = 0;
  let following = false;
  const latencies = [];
  const sequences = [];
  const reads = [
    () => api("GET", "/api/v1/supervision"),
    () => api("GET", `/api/v1/supervision/sessions/${session.id}/metrics?range=5m`),
    // One client at a time follows the journal, as a window catching up
    // does: pages after a sequence come oldest first and must follow on.
    async () => {
      if (following) return;
      following = true;
      try {
        const page = await api("GET", `/api/v1/supervision/events?after=${after}&limit=500`);
        for (const event of page.events) {
          if (event.sequence <= after)
            problems.push(`event ${event.sequence} was read twice or out of order`);
          after = event.sequence;
          sequences.push(event.sequence);
        }
      } finally {
        following = false;
      }
    },
    () => api("GET", "/api/v1/notifications?limit=50"),
  ];
  const reader = async (offset) => {
    for (let turn = offset; running; turn++) {
      const started = now();
      try {
        await reads[turn % reads.length]();
        latencies.push(now() - started);
      } catch (error) {
        problems.push(`a supervision read failed: ${error.message}`);
        running = false;
      }
    }
  };
  const readers = [0, 1, 2].map(reader);
  return async () => {
    running = false;
    await Promise.all(readers);
    metrics.supervisionReads = latencies.length;
    metrics.supervisionReadP95Ms = latencies.length > 0 ? round(percentile(latencies, 95)) : null;
    metrics.supervisionEventsRead = sequences.length;
    if (latencies.length === 0) problems.push("no supervision read finished while the terminal printed");
  };
}

// SUP-21: supervision must not cost a terminal its output, its speed or its
// input. A CPU rule low enough to be crossed by the printing process makes the
// sampler record events and the daemon create notifications during the burst.
async function supervisedOutput() {
  const rule = await api("POST", "/api/v1/notification-rules", {
    name: "Qualification CPU rule",
    trigger: { type: "cpu_above", percent: 1, seconds: 2 },
    scope: { kind: "all", id: null },
    center: true,
    desktop: false,
    enabled: true,
    cooldown_seconds: 0,
  });
  try {
    const quietRun = await burst("ascii", heaviest, {
      id: "S-12",
      name: `${heaviest} lines without supervision clients`,
    });
    const loaded = await burst("ascii", heaviest, {
      id: "S-12",
      name: `${heaviest} lines while three clients read supervision`,
      during: async ({ session, main, problems, metrics, done }) => {
        const stop = superviseWhileRunning(session, problems, metrics);
        try {
          await main.waitFor(done, budget(heaviest));
        } finally {
          await stop();
        }
      },
    });
    loaded.metrics.withoutSupervisionMs = quietRun.metrics.ms;
    if (quietRun.ok && loaded.metrics.ms > quietRun.metrics.ms * 2 + 3000) {
      loaded.problems.push(
        `the output took ${loaded.metrics.ms} ms while supervised, ${quietRun.metrics.ms} ms without`,
      );
    }
    const typed = await burst("ascii", heaviest, {
      id: "S-12",
      name: `20 lines typed during ${heaviest} lines while three clients read supervision`,
      during: async ({ session, main, problems, metrics, done }) => {
        const stop = superviseWhileRunning(session, problems, metrics);
        try {
          for (let index = 0; index < 20; index += 1) {
            main.type(`probe-${index}\r`);
            await sleep(20);
          }
          await main.waitFor(done, budget(heaviest));
          await main.waitFor("LINE probe-19", 30_000);
        } finally {
          await stop();
        }
      },
      after: async ({ session, problems }) => {
        const lines = (await exported(session.id, "all")).lines;
        const echoed = lines.filter((line) => /^LINE probe-\d+$/.test(line)).map((line) => line.slice(5));
        const expected = Array.from({ length: 20 }, (_, index) => `probe-${index}`);
        if (echoed.join(",") !== expected.join(",")) {
          problems.push(`the agent read ${JSON.stringify(echoed)} instead of each line once, in order`);
        }
      },
    });
    typed.problems = typed.problems.filter(
      (problem) => !/^line \d+ (reads|follows)|^the last line/.test(problem),
    );
    return [quietRun, loaded, typed];
  } finally {
    await api("DELETE", `/api/v1/notification-rules/${rule.id}`).catch(() => undefined);
  }
}

// S-13: the public integration API must not cost a terminal its output, its
// speed or its input either. While a terminal prints, three programs read
// through an integration token what an integration would (sessions, events,
// notifications, metrics and the Git status of the working tree), waiting as
// long as they are told when refused; three subscriptions follow the event
// stream; a fourth stops reading once it has opened; and an agent in another
// session reports through its adapter just under the rate Agent Bridge takes.
const INTEGRATION_SCOPES = [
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
// Runs in the reporting session. It sends what an adapter sends and nothing
// else, about 15 events a second, until its terminal closes.
const REPORTER = `
const env = process.env;
let sequence = Date.now() * 1000;
let accepted = 0;
let refused = 0;
let running = true;
process.stdin.on("data", () => {});
process.stdin.on("end", () => { running = false; });
async function report(type, detail) {
  sequence = Math.max(sequence + 1, Date.now() * 1000);
  const response = await fetch(env.AGENT_BRIDGE_URL + "/api/integrations/v1/agent-events", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.AGENT_BRIDGE_ADAPTER_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({
      protocol_version: "1.0",
      event_id: crypto.randomUUID(),
      source: env.AGENT_BRIDGE_ADAPTER,
      session_id: env.AGENT_BRIDGE_SESSION_ID,
      execution_id: env.AGENT_BRIDGE_EXECUTION_ID,
      event_type: type,
      occurred_at: Date.now(),
      sequence,
      payload: detail === undefined ? {} : { detail },
    }),
  });
  await response.arrayBuffer();
  if (response.ok) accepted += 1;
  else refused += 1;
}
await report("agent_connected", "startup");
console.log("REPORTER READY");
for (let turn = 0; running; turn += 1) {
  const started = Date.now();
  try {
    await report(turn % 2 === 0 ? "turn_started" : "turn_completed");
  } catch {
    refused += 1;
  }
  if (turn % 50 === 0) console.log("REPORTED " + accepted + " REFUSED " + refused);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, 66 - (Date.now() - started))));
}
`;
let integrationSetup = null;

async function integrationGet(secret, path) {
  const { port } = daemonInfo();
  const response = await fetch(`http://127.0.0.1:${port}/api/integrations/v1${path}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  const text = await response.text();
  return { status: response.status, retryAfter: Number(response.headers.get("retry-after") ?? 1), body: text };
}

async function prepareIntegrations() {
  if (integrationSetup) return integrationSetup;
  const dir = join(harness.home, "integration");
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      manifest_version: 1,
      id: "qualification-adapter",
      name: "Qualification adapter",
      version: "1.0.0",
      type: "adapter",
      agent: "Qualification agent",
      protocol_version: "1.0",
      description: "Reports turns as fast as Agent Bridge takes them, for the runtime qualification.",
      permissions: ["agent-events:write"],
      capabilities: ["agent_connected", "turn_started", "turn_completed"],
    }),
  );
  harness.cli(["integrations", "add", manifest, "--json"]);
  harness.cli(["integrations", "enable", "qualification-adapter", "--yes", "--json"]);
  const reporter = join(dir, "reporter.mjs");
  writeFileSync(reporter, REPORTER);
  await api("POST", "/api/v1/agents", {
    id: "qualification-reporter",
    name: "Qualification reporter",
    command: process.execPath,
    args: [reporter],
    adapter: "qualification-adapter",
  });
  profiles.add("qualification-reporter");
  const token = (name) =>
    api("POST", "/api/v1/integration-tokens", {
      name,
      scopes: INTEGRATION_SCOPES,
      resources: { kind: "all" },
      expires_in_days: 1,
    });
  const readers = (await token("Qualification readers")).secret;
  const stalled = (await token("Qualification subscriber that stops reading")).secret;
  const worktrees = await integrationGet(readers, "/worktrees");
  if (worktrees.status !== 200) throw new Error(`listing working trees answered ${worktrees.status}`);
  integrationSetup = { readers, stalled, worktree: JSON.parse(worktrees.body).items[0].id };
  return integrationSetup;
}

// Follows the event stream as an integration would, checking that events
// come once each and in order.
function followStream(secret, reporterId, problems) {
  const controller = new AbortController();
  const seen = { ready: false, events: 0, reported: 0, resyncs: 0, last: 0 };
  const done = (async () => {
    const { port } = daemonInfo();
    const response = await fetch(`http://127.0.0.1:${port}/api/integrations/v1/events/stream`, {
      headers: { Authorization: `Bearer ${secret}`, Accept: "text/event-stream" },
      signal: controller.signal,
    });
    if (response.status !== 200) {
      problems.push(`a subscription answered ${response.status}`);
      return;
    }
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const field = (name) =>
          block
            .split("\n")
            .find((line) => line.startsWith(`${name}:`))
            ?.slice(name.length + 1)
            .trim();
        const kind = field("event");
        if (kind === "ready") seen.ready = true;
        else if (kind === "resync") seen.resyncs += 1;
        else if (kind === "supervision_event") {
          const sequence = Number(field("id"));
          if (sequence <= seen.last) problems.push(`a subscription got event ${sequence} after ${seen.last}`);
          seen.last = sequence;
          seen.events += 1;
          if (JSON.parse(field("data")).session_id === reporterId) seen.reported += 1;
        }
      }
    }
  })().catch((error) => {
    if (error.name !== "AbortError") problems.push(`a subscription failed: ${error.message}`);
  });
  return {
    seen,
    stop: async () => {
      controller.abort();
      await done;
    },
  };
}

// Opens the event stream and stops reading it, as a program that hangs would.
async function stallStream(secret) {
  const { port } = daemonInfo();
  const socket = connect({ host: "127.0.0.1", port });
  await new Promise((resolve, reject) => {
    let head = "";
    socket.once("error", reject);
    socket.on("data", function opened(chunk) {
      head += chunk.toString("utf8");
      if (head.includes("event: ready")) {
        socket.off("data", opened);
        socket.pause();
        resolve();
      }
    });
    socket.write(
      `GET /api/integrations/v1/events/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n` +
        `Authorization: Bearer ${secret}\r\nAccept: text/event-stream\r\n\r\n`,
    );
  });
  return () => socket.destroy();
}

function integrationLoad(session, setup, reporterId, problems, metrics) {
  let running = true;
  let wake = () => undefined;
  const stopped = new Promise((resolve) => {
    wake = resolve;
  });
  const latencies = [];
  let refused = 0;
  const reads = [
    "/sessions",
    "/events?limit=100",
    "/notifications?limit=50",
    `/sessions/${session.id}/metrics?range=5m`,
    `/worktrees/${setup.worktree}/status`,
  ];
  const reader = async (offset) => {
    for (let turn = offset; running; turn++) {
      const started = now();
      try {
        const answer = await integrationGet(setup.readers, reads[turn % reads.length]);
        if (answer.status === 429) {
          refused += 1;
          await Promise.race([sleep(Math.min(answer.retryAfter * 1000, 2000)), stopped]);
        } else if (answer.status !== 200) {
          problems.push(`GET ${reads[turn % reads.length]} answered ${answer.status}: ${answer.body}`);
          running = false;
        } else {
          latencies.push(now() - started);
        }
      } catch (error) {
        problems.push(`an integration read failed: ${error.message}`);
        running = false;
      }
    }
  };
  const followers = [0, 1, 2].map(() => followStream(setup.readers, reporterId, problems));
  const readers = [0, 1, 2].map(reader);
  return async () => {
    running = false;
    wake();
    await Promise.all(readers);
    await Promise.all(followers.map((follower) => follower.stop()));
    metrics.integrationReads = latencies.length;
    metrics.integrationReadP95Ms = latencies.length > 0 ? round(percentile(latencies, 95)) : null;
    metrics.integrationRefused = refused;
    metrics.streamEvents = Math.min(...followers.map((follower) => follower.seen.events));
    metrics.streamAdapterEvents = Math.min(...followers.map((follower) => follower.seen.reported));
    metrics.streamResyncs = followers.reduce((sum, follower) => sum + follower.seen.resyncs, 0);
    if (latencies.length === 0) problems.push("no integration read finished while the terminal printed");
    for (const follower of followers) {
      if (!follower.seen.ready) problems.push("a subscription never said it was ready");
    }
    if (metrics.streamAdapterEvents === 0) problems.push("a subscription saw nothing the adapter reported");
  };
}

async function subscriptionsOpen() {
  return (await api("GET", "/api/v1/status")).integrations?.subscriptions ?? null;
}

async function integratedOutput() {
  const setup = await prepareIntegrations();
  const opened = [];
  const clients = [];
  const problems = [];
  const results = [];
  try {
    const quietRun = await burst("ascii", heaviest, {
      id: "S-13",
      name: `${heaviest} lines without integrations`,
    });
    results.push(quietRun);
    const reporter = await api("POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: "qualification-reporter",
      name: "Qualification reporter",
      cols: COLS,
      rows: ROWS,
    });
    opened.push(reporter);
    const reporterTerminal = await new TerminalClient(reporter.id).open();
    clients.push(reporterTerminal);
    await reporterTerminal.waitFor("REPORTER READY", 30_000);
    const stopStalled = await stallStream(setup.stalled);
    try {
      // The load starts before the output and ends after it, so the time
      // measured is the output's alone.
      const underLoad = (typed, wait = ({ main, done }) => main.waitFor(done, budget(heaviest))) => {
        let stop = async () => undefined;
        return {
          prepare: async ({ session, problems: runProblems, metrics }) => {
            stop = integrationLoad(session, setup, reporter.id, runProblems, metrics);
            try {
              await until(async () => (await subscriptionsOpen()) >= 4, "the subscriptions to open", 10_000, 50);
              metrics.subscriptionsOpen = await subscriptionsOpen();
            } catch (error) {
              await stop();
              throw error;
            }
          },
          during: async (context) => {
            const { main } = context;
            try {
              if (typed) {
                for (let index = 0; index < 20; index += 1) {
                  main.type(`probe-${index}\r`);
                  await sleep(20);
                }
              }
              await wait(context);
              if (typed) await main.waitFor("LINE probe-19", 30_000);
            } finally {
              await stop();
            }
          },
        };
      };
      const loaded = await burst("ascii", heaviest, {
        id: "S-13",
        name: `${heaviest} lines under integration load`,
        ...underLoad(false),
      });
      loaded.metrics.withoutIntegrationsMs = quietRun.metrics.ms;
      if (quietRun.ok && loaded.metrics.ms > quietRun.metrics.ms * 2 + 3000) {
        loaded.problems.push(
          `the output took ${loaded.metrics.ms} ms under integration load, ${quietRun.metrics.ms} ms without`,
        );
      }
      results.push(loaded);
      const typed = await burst("ascii", heaviest, {
        id: "S-13",
        name: `20 lines typed during ${heaviest} lines under integration load`,
        ...underLoad(true),
        after: async ({ session, problems: runProblems }) => {
          const lines = (await exported(session.id, "all")).lines;
          const echoed = lines.filter((line) => /^LINE probe-\d+$/.test(line)).map((line) => line.slice(5));
          const expected = Array.from({ length: 20 }, (_, index) => `probe-${index}`);
          if (echoed.join(",") !== expected.join(",")) {
            runProblems.push(`the agent read ${JSON.stringify(echoed)} instead of each line once, in order`);
          }
        },
      });
      typed.problems = typed.problems.filter(
        (problem) => !/^line \d+ (reads|follows)|^the last line/.test(problem),
      );
      results.push(typed);
      // HARD-32: the view drops and reconnects while the output runs and the
      // integrations keep reading; the screen it ends with must still be exact.
      const reconnected = await burst("ascii", heaviest, {
        id: "S-13",
        name: `${heaviest} lines under integration load while the view reconnects`,
        ...underLoad(false, async ({ session, main, clients, tracked, problems: runProblems, metrics, done }) => {
          let current = main;
          metrics.reconnections = 0;
          for (let index = 0; index < 5 && !current.seen(done); index += 1) {
            await sleep(100);
            current.drop();
            current = await new TerminalClient(session.id).open();
            clients.push(current);
            tracked.splice(0, tracked.length, ["the client after the reconnections", current]);
            metrics.reconnections += 1;
          }
          await current.waitFor(done, budget(heaviest));
          if (metrics.reconnections === 0) runProblems.push("the output ended before the view could reconnect");
        }),
      });
      results.push(reconnected);
    } finally {
      stopStalled();
    }
  } catch (error) {
    problems.push(String(error.message ?? error));
  } finally {
    await finish(opened, clients, problems);
  }
  // Nothing an integration opened outlives it.
  const metrics = {};
  const started = now();
  try {
    await until(async () => (await subscriptionsOpen()) === 0, "every subscription to end", 45_000, 250);
    metrics.subscriptionsEndedMs = round(now() - started);
  } catch (error) {
    problems.push(String(error.message ?? error));
  }
  results.push({ id: "S-13", name: "subscriptions end with their clients", problems, metrics });
  return results;
}

// The first session of a daemon makes the system load what it then keeps for
// the life of the process: on Windows, the pseudo-console, sockets and job
// objects take tens of handles. One session started, watched, read through
// supervision and Git, then deleted, keeps that out of the comparison, so the
// check measures what the scenarios leave behind, not the first use.
async function warmUp() {
  const opened = [];
  const clients = [];
  const problems = [];
  try {
    const session = await start("ascii", 1000, opened);
    const main = await new TerminalClient(session.id).open();
    clients.push(main);
    await begin(main, "ascii");
    await main.waitFor("ascii DONE 1000", budget(1000));
    // Releases before 0.4.0, measured for comparison, have no supervision.
    const supervised = await api("GET", "/api/v1/supervision").then(
      () => true,
      (error) => {
        if (String(error.message).includes("-> 404")) return false;
        throw error;
      },
    );
    if (supervised) {
      await api("GET", `/api/v1/supervision/sessions/${session.id}/metrics?range=5m`);
      await api("GET", "/api/v1/supervision/events?limit=50");
    }
    const listed = await api("GET", `/api/v1/projects/${project.id}/worktrees`);
    await api("GET", `/api/v1/worktrees/${listed.worktrees[0].id}/status?refresh=true`);
    main.close();
  } catch (error) {
    problems.push(String(error.message ?? error));
  } finally {
    await finish(opened, clients, problems);
  }
  if (problems.length > 0) throw new Error(`warming the daemon up failed: ${problems.join("; ")}`);
}

const RUNNERS = {
  "S-01": singleBurst,
  "S-02": concurrentBursts,
  "S-03": hiddenView,
  "S-04": reloadDuringOutput,
  "S-05": slowClient,
  "S-06": disconnected,
  "S-07": reconnectStorm,
  "S-08": resizeUnderLoad,
  "S-09": inputUnderLoad,
  "S-10": boundedMemory,
  "S-11": gitDuringOutput,
  "S-12": supervisedOutput,
  "S-13": integratedOutput,
};

async function main() {
  const port = await freePort();
  harness.cli(["start", "--port", String(port)]);
  daemonPid = daemonInfo().pid;
  const version = (await api("GET", "/api/v1/status")).version;
  token = await harness.browserToken();
  project = await api("POST", "/api/v1/projects", { path: harness.gitRepository() });
  await sleep(1000);
  const cold = processSample(daemonPid, { handles: true });
  await warmUp();
  await sleep(SETTLED_MS);
  const baseline = processSample(daemonPid, { handles: true });
  const results = [];
  const record = (result) => {
    result.ok = result.problems.length === 0;
    results.push(result);
    const metrics = Object.entries(result.metrics)
      .filter(([, value]) => typeof value !== "object")
      .map(([key, value]) => `${key}=${value}`)
      .join(" ");
    console.log(`${result.ok ? "PASS" : "FAIL"} ${result.id} ${result.name} | ${metrics}`);
    for (const problem of result.problems) console.log(`     ${problem}`);
  };
  for (const id of selected) {
    const runner = RUNNERS[id];
    if (!runner) throw new Error(`unknown scenario ${id}`);
    for (const result of await runner()) record(result);
  }
  const cycleRounds = Number(options.cycles);
  const cycles = cycleRounds > 0 ? await resourceCycles(cycleRounds) : null;
  if (cycles) record(cycles);
  for (const id of profiles) await api("DELETE", `/api/v1/agents/${id}`).catch(() => undefined);
  await sleep(SETTLED_MS);
  const end = processSample(daemonPid, { handles: true });
  const resources = {
    handlesCold: cold.handles,
    handlesBefore: baseline.handles,
    handlesAfter: end.handles,
    rssBeforeMiB: mib(baseline.rss),
    rssAfterMiB: mib(end.rss),
    rssLifetimePeakMiB: mib(end.peak),
    leftoverAgents: agentPids.filter(fixtureRunning).length,
  };
  const resourceProblems = [];
  if (resources.leftoverAgents > 0)
    resourceProblems.push(`${resources.leftoverAgents} agent processes outlived their sessions`);
  // The baseline is taken after one session warmed the daemon up (see warmUp); once cycles have
  // run, the end is compared with the level they settled at instead.
  const settled = cycles?.settledHandles ?? null;
  resources.handlesSettled = settled;
  const reference = settled ?? baseline.handles;
  const allowance = settled === null ? 32 : CYCLE_HANDLE_SLACK;
  if (reference !== null && end.handles !== null && end.handles - reference > allowance) {
    resourceProblems.push(
      `the daemon holds ${end.handles - reference} more handles than ${settled === null ? "after warming up, before the scenarios" : "after the first round of session cycles"}`,
    );
  }
  console.log(
    `${resourceProblems.length === 0 ? "PASS" : "FAIL"} resources | handles ${resources.handlesCold} cold, ${resources.handlesBefore} -> ${resources.handlesAfter}${settled === null ? "" : ` (${settled} after the first cycle round)`}, RSS ${resources.rssBeforeMiB} -> ${resources.rssAfterMiB} MiB, ${resources.leftoverAgents} leftover agents`,
  );
  for (const problem of resourceProblems) console.log(`     ${problem}`);
  return {
    machine: machine(),
    version,
    parameters: {
      scenarios: selected,
      loads,
      kinds,
      profile: options.profile,
      cycles: Number(options.cycles),
    },
    results,
    resources: { ...resources, ok: resourceProblems.length === 0, problems: resourceProblems },
  };
}

let failed = true;
try {
  const report = await main();
  failed = !report.resources.ok || report.results.some((result) => !result.ok);
  const passed = report.results.filter((result) => result.ok).length;
  console.log(
    `\n${passed} of ${report.results.length} scenario runs passed on ${report.machine.os} (${report.machine.arch})`,
  );
  if (options.out) writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
} finally {
  harness.cleanup();
}
process.exitCode = failed ? 1 : 0;
