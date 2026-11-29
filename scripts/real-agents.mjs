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
    agents: { type: "string", default: "codex,claude-code,opencode,gemini-cli" },
    settle: { type: "string", default: "8" },
    out: { type: "string" },
  },
});
const WANTED = options.agents.split(",").map((value) => value.trim());
const SETTLE_MS = Number(options.settle) * 1000;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const suffix = process.platform === "win32" ? ".exe" : "";

function binary(name, override) {
  if (process.env[override]) return process.env[override];
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(Boolean);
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
  if (name === "CLAUDECODE" || name.startsWith("CLAUDE_CODE_")) delete env[name];
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.now();
const userHome = os.homedir();
const redact = (path) => (path && path.startsWith(userHome) ? `~${path.slice(userHome.length)}` : path);

function cli(args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`agent-bridge ${args.join(" ")} failed: ${result.stderr}`);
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

function descendants(pid) {
  if (process.platform === "win32") {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
      ],
      { encoding: "utf8" },
    );
    const children = new Map();
    for (const line of out.trim().split(/\r?\n/)) {
      const [child, parent] = line.trim().split(/\s+/).map(Number);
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
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const children = new Map();
  for (const line of out.trim().split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(child);
  }
  const found = [];
  const pending = [pid];
  while (pending.length > 0) {
    for (const child of children.get(pending.pop()) ?? []) {
      found.push(child);
      pending.push(child);
    }
  }
  return found;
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
  const { port } = daemonInfo();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${session.id}`, [
    "agent-bridge.v1",
    `auth.${token}`,
  ]);
  socket.binaryType = "arraybuffer";
  let bytes = 0;
  let firstOutput = null;
  let alternateScreen = false;
  let controller = false;
  let resized = null;
  const recent = [];
  socket.onmessage = (event) => {
    if (typeof event.data === "string") {
      const message = JSON.parse(event.data);
      if (message.type === "attached" || message.type === "control") controller = message.controller === true;
      if (message.type === "resize") resized = `${message.cols}x${message.rows}`;
      return;
    }
    const frame = new Uint8Array(event.data);
    const payload = frame.subarray(frame[0] === 1 ? 9 : 13);
    if (payload.length > 0 && firstOutput === null) firstOutput = now() - created;
    bytes += payload.length;
    recent.push(Buffer.from(payload).toString("latin1"));
    if (recent.join("").includes("\x1b[?1049h")) alternateScreen = true;
    if (recent.length > 64) recent.shift();
  };
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error("terminal socket failed"));
  });
  await sleep(SETTLE_MS);
  socket.send(JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
  await sleep(1500);
  const tree = descendants(session.process_id);
  const snapshot = await api("GET", `/api/v1/sessions/${session.id}`);
  result.runningAfterSettle = snapshot.status === "running";
  result.firstOutputMs = firstOutput === null ? null : Math.round(firstOutput);
  result.outputBytes = bytes;
  result.alternateScreen = alternateScreen;
  result.controller = controller;
  result.resizeAcknowledged = resized;
  result.processTree = 1 + tree.length;

  const stopStarted = now();
  const stopped = await api("POST", `/api/v1/sessions/${session.id}/stop`);
  result.stopMs = Math.round(now() - stopStarted);
  result.finalStatus = stopped.status;
  await sleep(500);
  result.leftoverProcesses = [session.process_id, ...tree].filter(alive).length;
  socket.close();
  await api("DELETE", `/api/v1/sessions/${session.id}`);
  result.outcome =
    result.runningAfterSettle && bytes > 0 && result.leftoverProcesses === 0 ? "ok" : "check details";
  return result;
}

async function main() {
  const port = await freePort();
  cli(["start", "--port", String(port)]);
  const project = await api("POST", "/api/v1/projects", { path: gitRepository() });
  const token = await browserToken();
  const profiles = await api("GET", "/api/v1/agents");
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
    results,
  };
}

try {
  const report = await main();
  console.log(JSON.stringify(report, null, 2));
  if (options.out) writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
} finally {
  spawnSync(bridge, ["stop", "--yes"], { env });
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
