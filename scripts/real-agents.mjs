#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const { values: options } = parseArgs({
  options: {
    agents: {
      type: "string",
      default: "codex,claude-code,opencode,gemini-cli",
    },
    settle: { type: "string", default: "8" },
    out: { type: "string" },
  },
});
const WANTED = options.agents.split(",").map((value) => value.trim());
const SETTLE_MS = Number(options.settle) * 1000;
const QUIET_MS = 1000;
const QUIET_LIMIT_MS = 15_000;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { Terminal } = require("@xterm/headless");
const suffix = process.platform === "win32" ? ".exe" : "";
const ESC = String.fromCharCode(27);

function binary(name, override) {
  if (process.env[override]) return process.env[override];
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(
    Boolean,
  );
  for (const profile of ["release", "debug"]) {
    for (const target of targets) {
      const candidate = join(target, profile, `${name}${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`no build of ${name}; run cargo build --release first`);
}

const bridge = binary("agent-bridge", "AGENT_BRIDGE_BIN");
const home = mkdtempSync(join(os.tmpdir(), "agent-bridge-agents-"));
const data = join(home, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
for (const name of Object.keys(env)) {
  if (name === "CLAUDECODE" || name.startsWith("CLAUDE_CODE_"))
    delete env[name];
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.now();
const mib = (bytes) => Math.round((bytes / 1024 ** 2) * 10) / 10;
const userHome = os.homedir();
const redact = (path) =>
  path && path.startsWith(userHome) ? `~${path.slice(userHome.length)}` : path;

function cli(args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`agent-bridge ${args.join(" ")} failed: ${result.stderr}`);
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
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

async function browserToken() {
  const { code } = await api("POST", "/api/v1/auth/launch-code");
  const { port } = daemonInfo();
  const response = await fetch(
    `http://127.0.0.1:${port}/api/v1/auth/exchange`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    },
  );
  return (await response.json()).token;
}

function processTable() {
  if (process.platform === "win32") {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }',
      ],
      { encoding: "utf8" },
    );
    return out
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/).map(Number))
      .map(([pid, parent, bytes]) => ({ pid, parent, bytes }));
  }
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], {
    encoding: "utf8",
  });
  return out
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .map(([pid, parent, kib]) => ({ pid, parent, bytes: kib * 1024 }));
}

function descendants(pid, table = processTable()) {
  const children = new Map();
  for (const { pid: child, parent } of table) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  const found = [];
  const pending = [pid];
  while (pending.length > 0) {
    for (const child of children.get(pending.pop()) ?? []) {
      if (child === pid || found.includes(child)) continue;
      found.push(child);
      pending.push(child);
    }
  }
  return found;
}

function residentBytes(pids, table = processTable()) {
  const wanted = new Set(pids);
  return table
    .filter(({ pid }) => wanted.has(pid))
    .reduce((sum, { bytes }) => sum + bytes, 0);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function gitRepository() {
  const repo = join(home, "scratch-repo");
  mkdirSync(repo);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Agent Bridge Checks",
        "-c",
        "user.email=checks@agent-bridge.invalid",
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
  writeFileSync(join(repo, "README.md"), "Agent Bridge real-agent check\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  return repo;
}

function resizeKeepingHistory(term, cols, rows) {
  if (cols !== term.cols) term.resize(cols, term.rows);
  if (rows === term.rows) return;
  const grows = rows > term.rows && term.buffer.active.type === "normal";
  const base = term.buffer.active.baseY;
  term.resize(cols, rows);
  const after = term.buffer.active;
  const pulled = base - after.baseY;
  if (!grows || pulled <= 0) return;
  const row = after.cursorY - pulled + 1;
  const col = Math.min(after.cursorX, cols - 1) + 1;
  term.write(
    `${ESC}[${String(rows)};1H${"\n".repeat(pulled)}${ESC}[${String(row)};${String(col)}H`,
  );
}

function follow(port, token, sessionId, hooks = {}) {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`,
    ["agent-bridge.v1", `auth.${token}`],
  );
  socket.binaryType = "arraybuffer";
  const terminal = new Terminal({
    cols: 80,
    rows: 24,
    scrollback: 10_000,
    allowProposedApi: true,
  });
  let pending = Promise.resolve();
  let lastOutput = now();
  let restored;
  const snapshot = new Promise((done) => {
    restored = done;
  });
  const queue = (step) => {
    pending = pending.then(() => new Promise((done) => step(done)));
  };
  const resize = (cols, rows, reset) =>
    queue((done) =>
      terminal.write("", () => {
        if (reset) terminal.reset();
        resizeKeepingHistory(terminal, cols, rows);
        done();
      }),
    );
  const write = (bytes) => {
    lastOutput = now();
    queue((done) => terminal.write(bytes, done));
  };
  const attached = new Promise((done, fail) => {
    socket.onerror = () => fail(new Error("terminal socket failed"));
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        const message = JSON.parse(event.data);
        hooks.message?.(message);
        if (message.type === "attached") {
          if (!hooks.visible)
            socket.send(JSON.stringify({ type: "visibility", visible: false }));
          done(message);
        } else if (message.type === "resize" && message.cols && message.rows) {
          lastOutput = now();
          resize(message.cols, message.rows, false);
        }
        return;
      }
      const view = new DataView(event.data);
      const type = view.getUint8(0);
      if (type === 2) {
        resize(view.getUint16(9), view.getUint16(11), true);
        write(new Uint8Array(event.data, 13));
        queue((done) => {
          restored();
          done();
        });
      } else if (type === 1) {
        const payload = new Uint8Array(event.data, 9);
        hooks.output?.(payload);
        write(payload);
      }
    };
  });
  return {
    attached,
    snapshot,
    terminal,
    quietSince: () => lastOutput,
    drained: async () => {
      await pending;
      await new Promise((done) => terminal.write("", done));
    },
    send: (text) => socket.send(new TextEncoder().encode(text)),
    message: (value) => socket.send(JSON.stringify(value)),
    close: () => {
      socket.close();
      terminal.dispose();
    },
  };
}

async function waitQuiet(view) {
  const started = now();
  while (now() - started < QUIET_LIMIT_MS) {
    if (now() - view.quietSince() >= QUIET_MS) return true;
    await sleep(100);
  }
  return false;
}

async function screenState(view) {
  await view.drained();
  const { terminal } = view;
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const rows = [];
  for (let y = 0; y < terminal.rows; y++) {
    const line = buffer.getLine(buffer.baseY + y);
    const cells = [];
    for (let x = 0; x < terminal.cols; x++) {
      if (!line?.getCell(x, cell)) {
        cells.push(null);
        continue;
      }
      const linked = Boolean(cell.hasExtendedAttrs() && cell.extended.urlId);
      cells.push({
        text: `${cell.getChars() || " "}/${cell.getWidth()}`,
        foreground: `${cell.getFgColorMode()}/${cell.getFgColor()}`,
        background: `${cell.getBgColorMode()}/${cell.getBgColor()}`,
        link: linked,
        attributes: [
          cell.isBold(),
          cell.isItalic(),
          cell.isDim(),
          (linked ? cell.fg & 0x10000000 : cell.isUnderline()) ? 1 : 0,
          cell.isInverse(),
          cell.isInvisible(),
          cell.isStrikethrough(),
        ].join(","),
      });
    }
    rows.push(cells);
  }
  return {
    size: `${terminal.cols}x${terminal.rows}`,
    buffer: buffer.type,
    cursor: `${buffer.cursorX},${buffer.cursorY}`,
    modes: JSON.stringify(terminal.modes),
    rows,
  };
}

const digest = (state) =>
  createHash("sha256").update(JSON.stringify(state)).digest("hex");

const FIELDS = ["text", "foreground", "background", "attributes", "link"];

function compare(live, rebuilt) {
  let rows = 0;
  let cells = 0;
  let cellsExceptLinks = 0;
  const fields = Object.fromEntries(FIELDS.map((field) => [field, 0]));
  for (let y = 0; y < Math.max(live.rows.length, rebuilt.rows.length); y++) {
    const a = live.rows[y] ?? [];
    const b = rebuilt.rows[y] ?? [];
    let differs = false;
    for (let x = 0; x < Math.max(a.length, b.length); x++) {
      const different = FIELDS.filter(
        (field) => a[x]?.[field] !== b[x]?.[field],
      );
      for (const field of different) fields[field]++;
      if (different.length > 0) {
        cells++;
        differs = true;
      }
      if (different.some((field) => field !== "link")) cellsExceptLinks++;
    }
    if (differs) rows++;
  }
  return {
    size: live.size,
    sameSize: live.size === rebuilt.size,
    sameBuffer: live.buffer === rebuilt.buffer,
    sameCursor: live.cursor === rebuilt.cursor,
    sameModes: live.modes === rebuilt.modes,
    differentRows: rows,
    differentCells: cells,
    differentCellsExceptLinks: cellsExceptLinks,
    differentFields: fields,
  };
}

async function rebuiltMatches(port, token, sessionId, live) {
  let last = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const quiet = await waitQuiet(live);
    const fresh = follow(port, token, sessionId, { visible: false });
    await fresh.attached;
    await fresh.snapshot;
    await sleep(300);
    const outputBefore = live.quietSince();
    const difference = compare(
      await screenState(live),
      await screenState(fresh),
    );
    fresh.close();
    const sameExceptLinks =
      difference.sameSize &&
      difference.sameBuffer &&
      difference.sameCursor &&
      difference.sameModes &&
      difference.differentCellsExceptLinks === 0;
    const same = sameExceptLinks && difference.differentCells === 0;
    last = { ...difference, same, sameExceptLinks, quiet, attempts: attempt };
    if (same || live.quietSince() === outputBefore) return last;
  }
  return last;
}

async function resizeTo(live, acknowledged, cols, rows) {
  live.message({ type: "resize", cols, rows });
  const started = now();
  while (now() - started < 5000) {
    if (acknowledged() === `${cols}x${rows}`) return acknowledged();
    await sleep(50);
  }
  return acknowledged();
}

async function exercise(profile, project, token) {
  const result = {
    agent: profile.id,
    command: profile.command,
    resolved: redact(profile.availability.path ?? null),
    available: profile.availability.status === "available",
  };
  if (!result.available) {
    result.outcome = "not installed";
    result.detail = profile.availability.message ?? null;
    return result;
  }
  const created = now();
  const session = await api("POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: profile.id,
    cols: 120,
    rows: 32,
  });
  result.status = session.status;
  if (session.status !== "running") {
    result.outcome = "failed to start";
    result.detail = session.error;
    return result;
  }
  const { port, pid: daemonPid } = daemonInfo();
  let bytes = 0;
  let firstOutput = null;
  let alternateScreen = false;
  let controller = false;
  let resized = null;
  const recent = [];
  const live = follow(port, token, session.id, {
    visible: true,
    message: (message) => {
      if (message.type === "attached" || message.type === "control")
        controller = message.controller === true;
      if (message.type === "resize")
        resized = `${message.cols}x${message.rows}`;
    },
    output: (payload) => {
      if (payload.length > 0 && firstOutput === null)
        firstOutput = now() - created;
      bytes += payload.length;
      recent.push(Buffer.from(payload).toString("latin1"));
      if (recent.join("").includes(`${ESC}[?1049h`)) alternateScreen = true;
      if (recent.length > 64) recent.shift();
    },
  });
  await live.attached;
  await sleep(SETTLE_MS);

  const table = processTable();
  const tree = descendants(session.process_id, table);
  result.processTree = 1 + tree.length;
  result.memoryMiB = {
    agentProcesses: mib(residentBytes([session.process_id, ...tree], table)),
    agentBridgeDaemon: mib(residentBytes([daemonPid], table)),
  };

  const quietBeforeKey = await waitQuiet(live);
  const applicationKeys = live.terminal.modes.applicationCursorKeysMode;
  const arrow = (letter) =>
    applicationKeys ? `${ESC}O${letter}` : `${ESC}[${letter}`;
  const before = digest(await screenState(live));
  live.send(arrow("B"));
  await sleep(300);
  await waitQuiet(live);
  const after = digest(await screenState(live));
  live.send(arrow("A"));
  await sleep(300);
  await waitQuiet(live);
  result.arrowKey = {
    quietBefore: quietBeforeKey,
    applicationCursorKeys: applicationKeys,
    screenChanged: before !== after,
  };
  if (before === after) {
    live.send("x");
    await sleep(300);
    await waitQuiet(live);
    const typed = digest(await screenState(live));
    live.send(String.fromCharCode(127));
    await sleep(300);
    await waitQuiet(live);
    const erased = digest(await screenState(live));
    result.typedCharacter = {
      screenChanged: typed !== before,
      restoredByBackspace: erased === before,
    };
  }

  result.resizeAcknowledged = await resizeTo(live, () => resized, 100, 30);
  result.rebuiltAfterShrink = await rebuiltMatches(
    port,
    token,
    session.id,
    live,
  );
  result.growAcknowledged = await resizeTo(live, () => resized, 120, 36);
  result.rebuiltAfterGrow = await rebuiltMatches(port, token, session.id, live);

  const current = await api("GET", `/api/v1/sessions/${session.id}`);
  result.runningAfterChecks = current.status === "running";
  result.sameProcess = current.process_id === session.process_id;
  result.firstOutputMs = firstOutput === null ? null : Math.round(firstOutput);
  result.outputBytes = bytes;
  result.alternateScreen = alternateScreen;
  result.controller = controller;

  const allTree = [...new Set([...tree, ...descendants(session.process_id)])];
  const stopStarted = now();
  const stopped = await api("POST", `/api/v1/sessions/${session.id}/stop`);
  result.stopMs = Math.round(now() - stopStarted);
  result.finalStatus = stopped.status;
  await sleep(500);
  result.leftoverProcesses = [session.process_id, ...allTree].filter(
    alive,
  ).length;
  live.close();
  await api("DELETE", `/api/v1/sessions/${session.id}`);
  const healthy =
    result.runningAfterChecks &&
    result.sameProcess &&
    bytes > 0 &&
    result.leftoverProcesses === 0;
  const rebuilt = [result.rebuiltAfterShrink, result.rebuiltAfterGrow];
  result.outcome = !healthy
    ? "check details"
    : rebuilt.every((check) => check.same)
      ? "ok"
      : rebuilt.every((check) => check.sameExceptLinks)
        ? "ok except hyperlinks"
        : "check details";
  return result;
}

async function main() {
  const port = await freePort();
  cli(["start", "--port", String(port)]);
  const project = await api("POST", "/api/v1/projects", {
    path: gitRepository(),
  });
  const token = await browserToken();
  const profiles = await api("GET", "/api/v1/agents");
  await sleep(1000);
  const idle = mib(residentBytes([daemonInfo().pid]));
  const results = [];
  for (const id of WANTED) {
    const profile = profiles.find((candidate) => candidate.id === id);
    if (!profile) {
      results.push({ agent: id, outcome: "no such profile" });
      continue;
    }
    results.push(await exercise(profile, project, token));
  }
  return {
    machine: { os: `${os.type()} ${os.release()}`, arch: process.arch },
    version: (await api("GET", "/api/v1/status")).version,
    daemonIdleMiB: idle,
    results,
  };
}

try {
  const report = await main();
  console.log(JSON.stringify(report, null, 2));
  if (options.out)
    writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
} finally {
  spawnSync(bridge, ["stop", "--yes"], { env });
  rmSync(home, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 300,
  });
}
