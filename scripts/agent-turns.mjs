#!/usr/bin/env node
// A real agent, signed in with the user's own account, run through Agent Bridge on a synthetic
// repository: its adapter turned on (when it has one), one minimal task whose result is checked on
// disk, an interrupted task, the terminal closed and opened again, a second run, the adapter turned
// off, and the agent's own configuration compared before and after.
//
//   node scripts/agent-turns.mjs --agent claude-code|codex|opencode|antigravity --work <empty folder>
//     [--out result.json] [--screens <folder>] [--series N] [--hook-log <file>]
//
// --series adds N more turns after the first task, of several kinds (a file written, a reply without
// a tool, several tools, the view closed during the turn, an interruption, the session restarted every
// 25 turns, two busy processes during the middle third), each checked for its turn events, and with
// --hook-log the agent's own record of its hooks (Claude Code's --debug=hooks, kept on this machine):
// the hook, its exit status and duration, nothing it was given or printed.
//
// It records event kinds, states, timings, exit codes and hashes, never what the agent printed or
// was told. The screen is read only to know when to type; --screens writes it to a local folder to
// find out why a step waited in vain, and must never be published.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    agent: { type: "string" },
    work: { type: "string" },
    out: { type: "string" },
    screens: { type: "string" },
    // "ready" stops once the agent waits for a task, before anything is typed: to see its screens
    // (with --screens) and check that the script recognises them, at no cost.
    until: { type: "string" },
    // Launch options added for this session only, as JSON (a diagnostic such as Claude Code's
    // --debug-file); recorded in the result.
    extra: { type: "string" },
    // Variables added to the session's environment (JSON object), for that run only.
    env: { type: "string" },
    // A task other than the default one, for a diagnostic run.
    task: { type: "string" },
    // Closes the terminal view right after the task is typed and opens it again once the file is
    // written: the turn then ends with no client attached, as when a browser is closed.
    "detached-task": { type: "boolean", default: false },
    series: { type: "string", default: "0" },
    "hook-log": { type: "string" },
  },
});
if (!options.agent || !options.work) {
  console.error("usage: node scripts/agent-turns.mjs --agent <id> --work <empty folder> [--out file] [--screens folder]");
  process.exit(2);
}
const work = resolve(options.work);
mkdirSync(work, { recursive: true });
if (readdirSync(work).length > 0) throw new Error(`${work} is not empty`);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { Terminal } = require("@xterm/headless");
const suffix = process.platform === "win32" ? ".exe" : "";
const userHome = os.homedir();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.now();
const elapsed = (from) => Math.round(now() - from);
const ESC = "\u001b";
const ENTER = "\r";
const CLEAR_LINE = "\u0015";

const bridge = process.env.AGENT_BRIDGE_BIN ?? join(root, "target", "release", `agent-bridge${suffix}`);
const data = join(work, "agent-bridge");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
for (const name of Object.keys(env)) if (name === "CLAUDECODE" || name.startsWith("CLAUDE_CODE_")) delete env[name];

// What each agent keeps of its own, compared byte for byte before and after.
const NATIVE = {
  "claude-code": [join(userHome, ".claude", "settings.json")],
  codex: [join(process.env.CODEX_HOME ?? join(userHome, ".codex"), "config.toml")],
  opencode: [join(userHome, ".config", "opencode")],
  antigravity: [join(userHome, ".gemini", "antigravity-cli", "settings.json")],
};

// How each agent is driven. `ready` is what its screen shows once it waits for a task. `trust` is
// its question whether to trust the folder and the option that says yes; `approve` a permission
// question and the option that allows once. An option is chosen by moving the selection onto it and
// checking it is there before Enter is pressed: Enter alone would take whatever is selected, and
// Claude Code selects "No, exit" first.
const AGENTS = {
  "claude-code": {
    adapter: "claude-code",
    // `!` runs a command of the user's own, without the model; Esc then leaves its shell mode.
    probe: true,
    probeExit: ESC,
    trust: { screen: /Quick safety check|trust this folder/i, choice: /Yes, I trust this folder/ },
    ready: /\? for shortcuts|shift\+tab to cycle/i,
    approve: { screen: /Do you want to (create|make|proceed|write|edit)/i, choice: /\b1\. Yes(?!,)/ },
    interrupt: [ESC],
    exit: "/exit",
  },
  codex: {
    adapter: "codex",
    probe: true,
    // Trust is given for the run by the profile (see main), never answered on screen: the answer
    // would be written into config.toml.
    trust: null,
    // Its offer to update itself, with "Update now" selected: skipped for this start only.
    // Only while the question is on screen: the notice stays above the prompt once answered.
    dismiss: [{ screen: /Update available[\s\S]*\b2\. Skip\b[\s\S]*enter continue/i, choice: /\b2\. Skip\s*$/ }],
    ready: /context left|\? for shortcuts/i,
    approve: { screen: /Would you like to (make|run|apply)|Allow Codex to/i, choice: /\b1\. Yes/ },
    interrupt: [ESC],
    exit: "/quit",
  },
  opencode: {
    adapter: "opencode",
    probe: true,
    trust: null,
    ready: /ctrl\+p|ctrl\+x|tab (agents|switch)|commands/i,
    // Its choices are on one line, the selected one drawn in other colours: "Allow once" is chosen.
    approve: { screen: /Permission required/i, row: ["Allow once", "Allow always", "Reject"], wanted: 0 },
    // OpenCode asks for Esc twice to interrupt a turn.
    interrupt: [ESC, ESC],
    exit: "/exit",
  },
  antigravity: {
    adapter: null,
    // No adapter: its terminal interface is what is qualified (keys, resize, resources, a second
    // instance in another working tree).
    interfaceChecks: true,
    trust: { screen: /trust this folder|Do you trust/i, choice: /Yes, I trust this folder/ },
    ready: /type your|Ask anything|\? for shortcuts|shortcuts/i,
    approve: { screen: /Allow|Approve|Accept|Do you want to/i, choice: /Allow once|\b1\. Yes(?!,)|Accept once/ },
    interrupt: [ESC],
    exit: "/exit",
  },
};
const recipe = AGENTS[options.agent];
// How each terminal view's socket was closed: 1000 or 1005 when the test closed it, anything else is a finding.
const closes = [];
if (!recipe) throw new Error(`no recipe for ${options.agent}`);

function cli(args, extraEnv = {}) {
  const result = spawnSync(bridge, args, { env: { ...env, ...extraEnv }, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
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

const daemonInfo = () => JSON.parse(readFileSync(join(data, "daemon.json"), "utf8"));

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

function hashTree(path) {
  if (!existsSync(path)) return null;
  const hash = createHash("sha256");
  const visit = (current) => {
    if (statSync(current).isDirectory()) {
      for (const name of readdirSync(current).sort()) {
        if (name === "node_modules") continue;
        visit(join(current, name));
      }
    } else {
      hash.update(relative(path, current));
      hash.update(readFileSync(current));
    }
  };
  visit(path);
  return hash.digest("hex");
}
const nativeHashes = () =>
  Object.fromEntries(NATIVE[options.agent].map((path) => [path.startsWith(userHome) ? `~${path.slice(userHome.length)}` : path, hashTree(path)]));

function git(repo, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=Agent Bridge Checks", "-c", "user.email=checks@agent-bridge.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", "-C", repo, ...args],
    { encoding: "utf8", stdio: "pipe" },
  );
}

function syntheticRepository() {
  const repo = join(work, "repo");
  mkdirSync(repo);
  git(repo, "init", "--quiet");
  writeFileSync(join(repo, "README.md"), "Synthetic repository for an Agent Bridge qualification.\n");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "Start");
  return repo;
}

// One terminal view, as a browser tab holds it: the session's socket and a terminal emulator.
function view(sessionId, token, label) {
  const { port } = daemonInfo();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, ["agent-bridge.v1", `auth.${token}`]);
  socket.binaryType = "arraybuffer";
  const terminal = new Terminal({ cols: 120, rows: 32, scrollback: 2000, allowProposedApi: true });
  let pending = Promise.resolve();
  const queue = (step) => (pending = pending.then(() => new Promise((done) => step(done))));
  let shots = 0;
  let lastOutput = now();
  // The daemon disconnects a client that says nothing for 120 seconds (terminal-protocol.md, liveness);
  // the web interface sends `ping` every 10 seconds, and so does this view.
  const heartbeat = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" }));
  }, 5000);
  socket.addEventListener("close", (event) => {
    clearInterval(heartbeat);
    closes.push({ view: label, code: event.code });
  });
  const attached = new Promise((done, fail) => {
    socket.onerror = () => fail(new Error("terminal socket failed"));
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        const message = JSON.parse(event.data);
        if (message.type === "attached") done(message);
        else if (message.type === "resize") queue((next) => terminal.write("", () => (terminal.resize(message.cols, message.rows), next())));
        return;
      }
      const bytes = new DataView(event.data);
      const type = bytes.getUint8(0);
      if (type === 2) {
        const cols = bytes.getUint16(9);
        const rows = bytes.getUint16(11);
        queue((next) => terminal.write("", () => (terminal.reset(), terminal.resize(cols, rows), next())));
        queue((next) => terminal.write(new Uint8Array(event.data, 13), next));
      } else if (type === 1) {
        lastOutput = now();
        queue((next) => terminal.write(new Uint8Array(event.data, 9), next));
      }
    };
  });
  const text = async () => {
    await pending;
    await new Promise((done) => terminal.write("", done));
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let row = 0; row < terminal.rows; row++) lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    return lines.join("\n");
  };
  // For a menu laid out on one line, which of its labels is drawn differently from the others (its
  // colours, or reversed): the selected one. -1 when none or several stand out.
  const highlighted = async (labels) => {
    await text();
    const buffer = terminal.buffer.active;
    for (let row = 0; row < terminal.rows; row++) {
      const line = buffer.getLine(buffer.viewportY + row);
      const string = line?.translateToString(false) ?? "";
      const columns = labels.map((label) => string.indexOf(label));
      if (columns.some((column) => column < 0)) continue;
      const looks = columns.map((column) => {
        const cell = line.getCell(column + 1);
        return `${cell.getBgColorMode()}:${cell.getBgColor()}:${cell.getFgColorMode()}:${cell.getFgColor()}:${cell.isInverse()}`;
      });
      const odd = looks.findIndex((look) => looks.filter((other) => other === look).length === 1);
      return looks.filter((look) => look === looks[odd]).length === 1 && new Set(looks).size === 2 ? odd : -1;
    }
    return -1;
  };
  return {
    attached,
    text,
    highlighted,
    async quiet(ms, limit) {
      const deadline = now() + limit;
      while (now() < deadline) {
        if (now() - lastOutput >= ms) return true;
        await sleep(200);
      }
      return false;
    },
    async shot(name) {
      if (!options.screens) return;
      mkdirSync(options.screens, { recursive: true });
      writeFileSync(join(options.screens, `${options.agent}-${label}-${String(++shots).padStart(2, "0")}-${name}.txt`), await text());
    },
    async until(pattern, ms) {
      const deadline = now() + ms;
      while (now() < deadline) {
        if (pattern.test(await text())) return true;
        await sleep(250);
      }
      return false;
    },
    async type(value) {
      socket.send(new TextEncoder().encode(value));
      await sleep(400);
    },
    async submit(value) {
      for (const character of value) {
        socket.send(new TextEncoder().encode(character));
        await sleep(15);
      }
      await sleep(600);
      socket.send(new TextEncoder().encode(ENTER));
    },
    // Resizes the session's terminal, as a browser window does; the daemon answers with the new size.
    resize(cols, rows) {
      socket.send(JSON.stringify({ type: "resize", cols, rows }));
    },
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    close() {
      clearInterval(heartbeat);
      socket.close();
      terminal.dispose();
    },
  };
}

async function events(sessionId, after = 0) {
  const page = await api("GET", `/api/v1/supervision/events?session_id=${sessionId}&limit=500`);
  return page.events.filter((event) => event.sequence > after).sort((left, right) => left.sequence - right.sequence);
}
const lastSequence = async (sessionId) => (await events(sessionId)).at(-1)?.sequence ?? 0;
const kinds = (list) => list.map((event) => event.kind);
// Each event with the seconds between a reference moment and its arrival at Agent Bridge.
const timeline = (list, from) => list.map((event) => `${event.kind} +${((event.occurred_at - from) / 1000).toFixed(1)}s`);

async function waitForEvent(sessionId, wanted, ms) {
  const deadline = now() + ms;
  while (now() < deadline) {
    const found = (await events(sessionId)).find((event) => wanted.includes(event.kind));
    if (found) return found;
    await sleep(500);
  }
  return null;
}

async function supervisionRow(sessionId) {
  const overview = await api("GET", "/api/v1/supervision");
  const row = overview.sessions.find((item) => item.session_id === sessionId);
  return row && { status: row.status, agentState: row.agent_state, source: row.agent?.source ?? null, lastEvent: row.agent?.last_event ?? null, run: row.execution?.number ?? null };
}

async function waitUntilExited(sessionId, ms) {
  const deadline = now() + ms;
  while (now() < deadline) {
    const session = await api("GET", `/api/v1/sessions/${sessionId}`);
    if (session.status !== "running") return session;
    await sleep(500);
  }
  return null;
}

// What Agent Bridge measures of a session's processes; its sampler starts when they are asked for.
async function metricsOf(sessionId) {
  const deadline = now() + 20_000;
  let history = null;
  while (now() < deadline) {
    history = await api("GET", `/api/v1/supervision/sessions/${sessionId}/metrics`);
    if (history.latest && history.latest.memory_bytes != null) break;
    await sleep(1000);
  }
  const latest = history?.latest;
  return latest
    ? { cpuPercent: latest.cpu_percent, memoryMiB: latest.memory_bytes == null ? null : Math.round(latest.memory_bytes / 1048576), processes: latest.processes, reading: latest.reading, points: history.points.length }
    : { none: history?.reason ?? "no sample" };
}

const BACKSPACE = "\x7f";

// Moves the selection of a menu onto the line matching `choice`, checks it is there, then presses
// Enter. Presses nothing when it cannot tell which line is selected.
async function choose(terminal, choice) {
  const marker = /^\s*[│┃|]?\s*[❯›▶●>]\s/;
  for (let attempt = 0; attempt < 8; attempt++) {
    const lines = (await terminal.text()).split("\n");
    const wanted = lines.findIndex((line) => choice.test(line));
    if (wanted < 0) return false;
    // The selection marker of the same menu: the nearest marked line within a few lines of the
    // option (the agent's own transcript above may use the same marker for the prompt).
    let selected = -1;
    for (let distance = 0; distance <= 4 && selected < 0; distance++) {
      if (marker.test(lines[wanted - distance] ?? "")) selected = wanted - distance;
      else if (marker.test(lines[wanted + distance] ?? "")) selected = wanted + distance;
    }
    if (selected < 0) return false;
    if (wanted === selected) {
      await terminal.type(ENTER);
      return true;
    }
    await terminal.type(selected < wanted ? `${ESC}[B` : `${ESC}[A`);
  }
  return false;
}

// The same for a menu on one line, moved through with the arrow keys left and right.
async function chooseInRow(terminal, labels, wanted) {
  for (let attempt = 0; attempt < labels.length + 2; attempt++) {
    const selected = await terminal.highlighted(labels);
    if (selected < 0) return false;
    if (selected === wanted) {
      await terminal.type(ENTER);
      return true;
    }
    await terminal.type(selected < wanted ? `${ESC}[C` : `${ESC}[D`);
    await sleep(600);
  }
  return false;
}

async function answerQuestions(terminal, result, ms) {
  // The trust question first, answered yes for the synthetic folder; then ready for a task.
  const deadline = now() + ms;
  result.trustAttempts = 0;
  while (now() < deadline) {
    const screen = await terminal.text();
    if (recipe.trust && recipe.trust.screen.test(screen)) {
      if (result.trustAttempts === 0) await terminal.shot("trust");
      if (result.trustAttempts >= 3) return false;
      result.trustAttempts += 1;
      await terminal.quiet(1500, 5000);
      result.trustAnswered = await choose(terminal, recipe.trust.choice);
      await sleep(3000);
      continue;
    }
    const offer = (recipe.dismiss ?? []).find((item) => item.screen.test(screen));
    if (offer) {
      result.dismissed = [...(result.dismissed ?? []), String(offer.screen)];
      if (result.dismissed.length > 3) return false;
      await terminal.shot("dismiss");
      await terminal.quiet(1500, 5000);
      await choose(terminal, offer.choice);
      await sleep(2000);
      continue;
    }
    if (recipe.ready.test(screen) && (await terminal.quiet(2000, 4000)) && recipe.ready.test(await terminal.text())) return true;
    await sleep(500);
  }
  return false;
}

// The run's credential and ids, written by a command the user runs in the agent (`!`, which every
// agent with an adapter here runs without its model) into a file outside the repository, so that
// the test can check afterwards that Agent Bridge refuses the credential once the run is over.
async function probe(terminal, file) {
  const script = "require('fs').writeFileSync(process.argv[1],JSON.stringify({token:process.env.AGENT_BRIDGE_ADAPTER_TOKEN||null,session:process.env.AGENT_BRIDGE_SESSION_ID||null,execution:process.env.AGENT_BRIDGE_EXECUTION_ID||null}))";
  await terminal.type("!");
  await sleep(800);
  await terminal.submit(`node -e "${script}" "${file.replaceAll("\\", "/")}"`);
  const deadline = now() + 30_000;
  while (now() < deadline && !existsSync(file)) await sleep(500);
  await sleep(1500);
  if (!existsSync(file)) return null;
  // Leaves the agent's shell mode, where it stays in one, without sending anything.
  if (recipe.probeExit) await terminal.type(recipe.probeExit);
  return JSON.parse(readFileSync(file, "utf8"));
}

// What Agent Bridge answers an adapter that reports with a given credential.
async function reportWith(credential) {
  if (!credential?.token) return null;
  const { port } = daemonInfo();
  const response = await fetch(`http://127.0.0.1:${port}/api/integrations/v1/agent-events`, {
    method: "POST",
    headers: { Authorization: `Bearer ${credential.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      protocol_version: "1.0",
      event_id: crypto.randomUUID(),
      source: recipe.adapter,
      session_id: credential.session,
      execution_id: credential.execution,
      event_type: "agent_connected",
      occurred_at: Date.now(),
      payload: { detail: "resume" },
    }),
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, code: body.code ?? body.error?.code ?? null };
}

// --- A series of turns (--series) ---------------------------------------------------------------

const eventsAfter = async (sessionId, after) =>
  (await api("GET", `/api/v1/supervision/events?session_id=${sessionId}&after=${after}&limit=500`)).events.sort((left, right) => left.sequence - right.sequence);

// Claude Code's record of its hooks (--debug=hooks), reduced to the hook, its exit status and its
// duration; the command and anything else on the line are dropped.
function hookRecord(file, from, to) {
  if (!file || !existsSync(file)) return null;
  const found = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const at = Date.parse(line.slice(0, 24));
    if (!(at >= from && at <= to) || !line.includes("Hooks:")) continue;
    const finished = /Hooks: (\w+)(?::\w+)? .* finished with status (-?\d+) \((\d+)ms\)/.exec(line);
    if (finished) found.push({ hook: finished[1], status: Number(finished[2]), ms: Number(finished[3]), atMs: at - from });
    else if (/fail|error|timed out|cancel/i.test(line)) found.push({ hook: /Hooks: (\w+)/.exec(line)?.[1] ?? "?", problem: (/(failed|error|timed out|cancel\w*)/i.exec(line)?.[1] ?? "?").toLowerCase(), atMs: at - from });
  }
  return found;
}

const TURN_PROMPTS = {
  file: (k, mark) => `Create a file named turn-${k}.txt in the current folder containing exactly ${mark} on one line. Do not create or change any other file.`,
  reply: () => "Reply with the single word ok and nothing else. Do not use any tool.",
  tools: (k) => `List the files in the current folder with a shell command, then create a file named tools-${k}.txt containing only the number of entries it listed. Do not create or change any other file.`,
  detached: () => "Write a paragraph of about one hundred words on why automated tests matter. Do not use any tool.",
  interrupt: () => "Count from 1 to 300, one number per line, slowly, explaining each number in a sentence. Do not use any tool.",
};

function turnKind(k) {
  if (k % 10 === 7) return "interrupt";
  return ["file", "reply", "tools", "detached", "reply"][(k - 1) % 5];
}

// Two processes that keep a processor each busy: a machine doing something else meanwhile.
function busyProcessors(count) {
  return Array.from({ length: count }, () => spawn(process.execPath, ["-e", "for(;;){}"], { stdio: "ignore" }));
}

async function series(count, { session, worktree, token, terminal, result }) {
  const record = { planned: count, turns: [], restarts: [], load: { processes: 2, from: Math.floor(count / 3) + 1, to: Math.floor((2 * count) / 3) } };
  result.series = record;
  const expected = new Set(["qualification.txt"]);
  let busy = [];
  let run = 1;
  // The state the previous turn left. After an interrupted turn it is still "turn running" (Claude
  // Code runs no hook on an interruption), and the next turn's `turn_started` changes nothing: the
  // adapter protocol answers it `unchanged` and records nothing (adapter-protocol.md, Answers). Its
  // UserPromptSubmit hook must still have run.
  let stateBefore = null;
  try {
    for (let k = 1; k <= count; k++) {
      if (k === record.load.from && record.load.to >= record.load.from) busy = busyProcessors(record.load.processes);
      if (k === record.load.to + 1) busy.splice(0).forEach((child) => child.kill());

      // A new run of the agent every 25 turns, as after closing it.
      if (k > 1 && k % 25 === 1) {
        const restart = { beforeTurn: k };
        const before = await lastSequence(session.id);
        await terminal.type(CLEAR_LINE);
        await terminal.submit(recipe.exit);
        const exited = await waitUntilExited(session.id, 60_000);
        restart.exited = exited ? { status: exited.status, exitCode: exited.exit_code ?? null } : "stopped by Agent Bridge";
        if (!exited) await api("POST", `/api/v1/sessions/${session.id}/stop`);
        terminal.close();
        await api("POST", `/api/v1/sessions/${session.id}/restart`);
        run++;
        terminal = view(session.id, token, `run-${run}`);
        await terminal.attached;
        restart.ready = await answerQuestions(terminal, {}, 120_000);
        restart.connected = Boolean(await waitForEvent(session.id, ["agent_connected"], 30_000).then(async () => (await eventsAfter(session.id, before)).find((event) => event.kind === "agent_connected")));
        record.restarts.push(restart);
        stateBefore = null;
        if (!restart.ready || !restart.connected) {
          record.failedAt = { turn: k, why: "the agent was not ready again after its restart" };
          break;
        }
      }

      const kind = turnKind(k);
      const mark = `fq2-${randomBytes(5).toString("hex")}`;
      const turn = { k, kind, run, underLoad: busy.length > 0, approvals: 0 };
      if (recipe.approve.screen.test(await terminal.text())) {
        turn.questionLeftOpen = true;
        await terminal.type(ESC);
        await sleep(2000);
      }
      await terminal.type(CLEAR_LINE);
      const before = await lastSequence(session.id);
      const startedWall = Date.now();
      const started = now();
      await terminal.submit(TURN_PROMPTS[kind](k, mark));
      const file = kind === "file" ? `turn-${k}.txt` : kind === "tools" ? `tools-${k}.txt` : null;
      if (file) expected.add(file);
      const seen = () => eventsAfter(session.id, before);

      if (kind === "interrupt") {
        await sleep(6000);
        for (const key of recipe.interrupt) await terminal.type(key);
        await terminal.quiet(3000, 30_000);
        await sleep(5000);
      } else if (kind === "detached") {
        terminal.close();
        const deadline = now() + 180_000;
        while (now() < deadline && !(await seen()).some((event) => event.kind === "agent_turn_completed")) await sleep(1000);
        turn.endedWhileDetached = (await seen()).some((event) => event.kind === "agent_turn_completed");
        terminal = view(session.id, token, `after-turn-${k}`);
        await terminal.attached;
        await sleep(1500);
      } else {
        const deadline = now() + 240_000;
        let quietSince = null;
        while (now() < deadline) {
          if ((await seen()).some((event) => event.kind === "agent_turn_completed")) break;
          const screen = await terminal.text();
          if (recipe.approve.screen.test(screen) && turn.approvals < 4) {
            await terminal.quiet(1000, 4000);
            turn.approvals += 1;
            turn.approved = await choose(terminal, recipe.approve.choice);
            await sleep(2000);
            quietSince = null;
            continue;
          }
          // Waiting at its prompt with nothing drawn for a while and no end of turn reported: given
          // half a minute more, then recorded as missing.
          if (recipe.ready.test(screen) && (await terminal.quiet(5000, 6000))) {
            quietSince ??= now();
            if (now() - quietSince > 30_000) break;
          } else quietSince = null;
          await sleep(1000);
        }
      }
      await sleep(1500);
      const list = await seen();
      const at = (wanted) => {
        const found = list.find((event) => event.kind === wanted);
        return found ? Math.round(found.occurred_at - startedWall) : null;
      };
      turn.ms = elapsed(started);
      turn.events = kinds(list);
      turn.startedMs = at("agent_turn_started");
      turn.completedMs = at("agent_turn_completed");
      turn.state = (await supervisionRow(session.id))?.agentState ?? null;
      turn.hooks = hookRecord(options["hook-log"] && resolve(options["hook-log"]), startedWall - 1000, Date.now());
      if (file) {
        const path = join(worktree.path, file);
        const content = existsSync(path) ? readFileSync(path, "utf8").trim() : null;
        turn.fileOk = kind === "file" ? content === mark : content !== null && /^\d+$/.test(content);
      }
      turn.otherChanges = git(worktree.path, "status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .filter((line) => line && !expected.has(line.slice(3).trim())).length;

      const problems = [];
      turn.stateBefore = stateBefore;
      if (turn.startedMs === null) {
        const unchanged = stateBefore === "turn_running";
        const prompted = turn.hooks?.some((hook) => hook.hook === "UserPromptSubmit" && hook.status === 0);
        if (!unchanged) problems.push("no turn_started");
        else if (turn.hooks && !prompted) problems.push("no turn_started, and no UserPromptSubmit hook in the log");
        else turn.startedUnchanged = true;
      }
      if (kind === "interrupt") {
        if (turn.completedMs !== null) problems.push("an interrupted turn reported as completed");
      } else {
        if (turn.completedMs === null) problems.push("no turn_completed");
        if (kind === "detached" && !turn.endedWhileDetached) problems.push("not completed while no view was attached");
        if (file && !turn.fileOk) problems.push("the file is not as asked");
      }
      if (turn.otherChanges > 0) problems.push("other files changed");
      if (turn.hooks && turn.hooks.some((hook) => hook.problem || hook.status !== 0)) problems.push("a hook did not end with status 0");
      if (turn.events.some((kind) => kind === "agent_turn_failed")) problems.push("turn_failed");
      turn.ok = problems.length === 0;
      if (problems.length) turn.problems = problems;
      stateBefore = turn.state;
      record.turns.push(turn);
      console.log(`turn ${k} ${kind} ${turn.ok ? "ok" : `FAILED: ${problems.join(", ")}`} (${turn.ms} ms)`);
      if (!turn.ok) {
        record.failedAt = { turn: k, why: problems.join(", ") };
        break;
      }
    }
  } finally {
    busy.forEach((child) => child.kill());
  }
  record.completed = record.turns.filter((turn) => turn.ok).length;
  const durations = (kind) => record.turns.filter((turn) => turn.kind === kind && turn.completedMs !== null).map((turn) => turn.completedMs);
  record.completedMsByKind = Object.fromEntries(["file", "reply", "tools", "detached"].map((kind) => [kind, durations(kind)]));
  return terminal;
}

async function main() {
  const result = { agent: options.agent, startedAt: new Date().toISOString(), steps: {} };
  const marker = `fq-${options.agent}-${randomBytes(6).toString("hex")}`;
  result.nativeBefore = nativeHashes();

  // Codex's conflict check reads the configuration of the Agent Bridge process; the test's Agent
  // Bridge reads an empty one, and the session gets the real one (agent-integrations.md, Codex).
  const daemonEnv = {};
  if (options.agent === "codex") {
    daemonEnv.CODEX_HOME = join(work, "codex-home-for-the-conflict-check");
    mkdirSync(daemonEnv.CODEX_HOME);
  }
  const port = await freePort();
  const started = cli(["start", "--port", String(port)], daemonEnv);
  if (started.code !== 0) throw new Error(`agent-bridge start: ${started.stderr}`);
  result.agentBridge = (await api("GET", "/api/v1/status")).version;

  const repo = syntheticRepository();
  const project = await api("POST", "/api/v1/projects", { path: repo });
  const newWorktree = async (branch) => {
    let operation = await api("POST", `/api/v1/projects/${project.id}/worktrees`, { mode: "new_branch", branch });
    while (operation.state === "running") {
      await sleep(200);
      operation = await api("GET", `/api/v1/git/operations/${operation.id}`);
    }
    if (operation.state !== "succeeded") throw new Error(`worktree: ${operation.error}`);
    return api("GET", `/api/v1/worktrees/${operation.worktree_id}`);
  };
  const worktree = await newWorktree(`qualification/${options.agent}`);

  const preset = await api("GET", `/api/v1/agents/${options.agent}`);
  // The session runs with the user's own Codex configuration (its default folder, given explicitly
  // since the test's Agent Bridge has another), and is told for this run only that the synthetic
  // folder is trusted, so that Codex neither asks nor writes the answer into config.toml.
  // OpenCode keeps the prompts typed into it in its state folder: the session gets one of the test's
  // own, so that the test's prompts stay out of the user's history.
  const profileEnv =
    options.agent === "codex"
      ? { CODEX_HOME: process.env.CODEX_HOME ?? join(userHome, ".codex") }
      : options.agent === "opencode"
        ? { XDG_STATE_HOME: join(work, "opencode-state") }
        : {};
  Object.assign(profileEnv, options.env ? JSON.parse(options.env) : {});
  const profileArgs = [...(recipe.args ?? []), ...(options.extra ? JSON.parse(options.extra) : [])];
  if (options["hook-log"]) profileArgs.push("--debug=hooks", "--debug-file", resolve(options["hook-log"]));
  if (options.agent === "codex") {
    // Codex decides trust for a working tree by its repository's main folder. A `-c` key is split
    // at every dot, so that folder's path must have none.
    const key = process.platform === "win32" ? repo.replaceAll("/", "\\").toLowerCase() : repo;
    if (key.includes(".")) throw new Error(`the synthetic repository's path has a dot: ${key}`);
    profileArgs.push("-c", `projects.${key}.trust_level="trusted"`);
  }
  if (recipe.adapter) {
    const enabled = cli(["integrations", "enable", recipe.adapter, "--yes", "--json"], daemonEnv);
    result.steps.adapterEnabled = { code: enabled.code };
    if (enabled.code !== 0) result.steps.adapterEnabled.message = enabled.stderr.trim().split("\n").at(-1);
  }
  await api("PUT", `/api/v1/agents/${options.agent}`, {
    name: preset.name,
    command: preset.command,
    args: profileArgs,
    env: profileEnv,
    adapter: recipe.adapter,
  });
  const profile = await api("GET", `/api/v1/agents/${options.agent}`);
  result.profile = { command: profile.command, args: profile.args.map((arg) => (arg.toLowerCase().includes(work.toLowerCase().replaceAll("/", "\\")) || arg.includes(work) ? "projects.<synthetic folder>.trust_level=\"trusted\"" : arg === resolve(options["hook-log"] ?? "") ? "<hook log>" : arg)), adapter: profile.adapter, availability: profile.availability.status };
  result.agentVersion = spawnSync(profile.availability.path, ["--version"], { encoding: "utf8", timeout: 30_000 }).stdout?.trim().split(/\r?\n/)[0] ?? null;

  const token = await browserToken();
  const launched = now();
  const session = await api("POST", "/api/v1/sessions", { project_id: project.id, worktree_id: worktree.id, profile_id: profile.id, cols: 120, rows: 32 });
  result.steps.started = { status: session.status, inWorktree: session.worktree_id === worktree.id };
  let terminal = view(session.id, token, "first");
  await terminal.attached;

  // 1. Ready for a task, after the agent's own questions.
  result.steps.ready = { reached: await answerQuestions(terminal, result.steps, 120_000), ms: elapsed(launched) };
  await terminal.shot("ready");
  if (options.until === "ready") {
    terminal.close();
    await api("POST", `/api/v1/sessions/${session.id}/stop`);
    await sleep(3000);
    result.nativeAfter = nativeHashes();
    result.nativeUnchanged = JSON.stringify(result.nativeBefore) === JSON.stringify(result.nativeAfter);
    return result;
  }
  if (recipe.adapter) {
    const connected = await waitForEvent(session.id, ["agent_connected"], 30_000);
    result.steps.connected = connected ? { kind: connected.kind, execution: connected.execution_id === null ? null : "run 1" } : null;
  }

  let firstCredential = null;
  if (recipe.adapter && recipe.probe) {
    result.steps.probeSequence = await lastSequence(session.id);
    firstCredential = await probe(terminal, join(work, "probe-first-run.json"));
    result.steps.probe = firstCredential
      ? { tokenPresent: Boolean(firstCredential.token), session: firstCredential.session === session.id }
      : { written: false };
  }

  // An agent may report its shell command as a turn of its own: that report is waited for, so that
  // it is not taken for the task's.
  if (firstCredential) {
    const probeBefore = result.steps.probeSequence;
    await sleep(8000);
    result.steps.probe.events = kinds(await events(session.id, probeBefore));
  }

  // 2. The minimal task.
  const taskStarted = now();
  const taskStartedAt = Date.now();
  const before = await lastSequence(session.id);
  await terminal.submit(options.task ?? `Create a file named qualification.txt in the current folder containing exactly ${marker} on one line. Do not create or change any other file.`);
  const task = { approvals: 0 };
  const deadline = now() + 240_000;
  const target = join(worktree.path, "qualification.txt");
  if (options["detached-task"]) {
    terminal.close();
    while (now() < deadline && !existsSync(target)) await sleep(500);
    await sleep(20_000);
    task.detached = { eventsWhileDetached: kinds(await events(session.id, before)) };
    terminal = view(session.id, token, "after-detach");
    await terminal.attached;
    await sleep(1500);
  }
  while (now() < deadline) {
    const screen = await terminal.text();
    if (recipe.approve.screen.test(screen) && task.approvals < 3) {
      await terminal.shot("approval");
      await terminal.quiet(1000, 4000);
      task.approvals += 1;
      task.approved = recipe.approve.row
        ? await chooseInRow(terminal, recipe.approve.row, recipe.approve.wanted)
        : await choose(terminal, recipe.approve.choice);
      await sleep(2000);
      continue;
    }
    // Since v1.0.0-rc.3 Codex's end of turn is reported as waiting at the prompt (FQ-F09), and an
    // OpenCode answer stopped by the user as interrupted (FQ-F10).
    const ended = (await events(session.id, before)).some((event) =>
      ["agent_turn_completed", "agent_state_changed", "agent_turn_failed", "agent_input_requested", "agent_turn_interrupted"].includes(event.kind),
    );
    const produced = options.task ? now() - taskStarted > 8000 : existsSync(target);
    if (produced && ended) {
      task.endedBy = "an event";
      break;
    }
    // The file is there and the agent waits for input again, with no event: the turn is over as far
    // as the screen tells; whether an event should have come is recorded, not assumed.
    if (produced && recipe.ready.test(screen) && (await terminal.quiet(5000, 6000)) && recipe.ready.test(await terminal.text())) {
      task.endedBy = "the screen";
      break;
    }
    await sleep(1000);
  }
  await terminal.quiet(5000, 60_000);
  await terminal.shot("after-task");
  task.ms = elapsed(taskStarted);
  task.fileWritten = existsSync(target);
  task.fileExact = task.fileWritten && readFileSync(target, "utf8").trim() === marker;
  task.otherChanges = git(worktree.path, "status", "--porcelain").split("\n").filter((line) => line && !line.endsWith("qualification.txt")).length;
  task.mainCheckoutUnchanged = git(repo, "status", "--porcelain").trim() === "";
  task.events = kinds(await events(session.id, before));
  task.timeline = timeline(await events(session.id, before), taskStartedAt);
  task.state = await supervisionRow(session.id);
  result.steps.task = task;
  if (options.until === "task") {
    await sleep(15_000);
    task.eventsAfterWait = kinds(await events(session.id, before));
    terminal.close();
    await api("POST", `/api/v1/sessions/${session.id}/stop`);
    await sleep(3000);
    result.nativeAfter = nativeHashes();
    result.nativeUnchanged = JSON.stringify(result.nativeBefore) === JSON.stringify(result.nativeAfter);
    result.socketCloses = closes;
    return result;
  }

  if (Number(options.series) > 0) {
    terminal = await series(Number(options.series), { session, worktree, token, terminal, result });
  }

  // 3. An interrupted task: the end of a turn must not be reported as a success. A question still
  // open is cancelled first, so that nothing typed lands in it.
  // Not when the series stopped at a failure: no further turn is sent.
  if (result.series?.failedAt) result.steps.interrupted = { skipped: "the series stopped at a failure" };
  else {
    if (recipe.approve.screen.test(await terminal.text())) {
      result.steps.task.questionLeftOpen = true;
      await terminal.type(ESC);
      await sleep(3000);
    }
    if (!(await answerQuestions(terminal, {}, 30_000))) result.steps.task.notReadyAfterTask = true;
    const interruptBefore = await lastSequence(session.id);
    const interruptStartedAt = Date.now();
    await terminal.submit("Count from 1 to 300, one number per line, slowly, explaining each number in a sentence.");
    await sleep(6000);
    for (const key of recipe.interrupt) await terminal.type(key);
    // Long enough for an agent's own "waiting for input" notice after an interruption, if it sends one.
    await sleep(70_000);
    await terminal.shot("after-interrupt");
    result.steps.interrupted = {
      events: kinds(await events(session.id, interruptBefore)),
      timeline: timeline(await events(session.id, interruptBefore), interruptStartedAt),
      state: await supervisionRow(session.id),
    };
  }

  // 4. The terminal closed and opened again, as a browser is.
  const shown = await terminal.text();
  terminal.close();
  await sleep(3000);
  const running = (await api("GET", `/api/v1/sessions/${session.id}`)).status;
  terminal = view(session.id, token, "reopened");
  await terminal.attached;
  await sleep(1500);
  const back = await terminal.text();
  const hash = (text) => createHash("sha256").update(text.replace(/\s+$/gm, "")).digest("hex");
  result.steps.reopened = { runningWithoutView: running === "running", sameScreen: hash(back) === hash(shown) };

  // 4b. The terminal interface of an agent without an adapter: keys, a resize, the resources Agent
  // Bridge measures, a second instance in another working tree, and the two being independent.
  if (recipe.interfaceChecks) {
    const checks = {};
    await terminal.type("qkeys");
    await sleep(1500);
    const typed = (await terminal.text()).includes("qkeys");
    for (let index = 0; index < 5; index++) await terminal.type(BACKSPACE);
    await sleep(1500);
    checks.keys = { typedShown: typed, erasedWithBackspace: !(await terminal.text()).includes("qkeys") };
    terminal.resize(90, 26);
    await sleep(4000);
    const narrow = await terminal.text();
    checks.resize = {
      to: terminal.size(),
      widestLine: Math.max(...narrow.split("\n").map((line) => line.replace(/\s+$/, "").length)),
      readyAtThatSize: recipe.ready.test(narrow),
    };
    terminal.resize(120, 32);
    await sleep(4000);
    checks.resize.back = terminal.size();
    checks.resize.readyBack = recipe.ready.test(await terminal.text());
    checks.metrics = await metricsOf(session.id);
    await terminal.shot("after-resize");

    const otherTree = await newWorktree(`qualification/${options.agent}-2`);
    const other = await api("POST", "/api/v1/sessions", { project_id: project.id, worktree_id: otherTree.id, profile_id: profile.id, cols: 120, rows: 32 });
    const otherView = view(other.id, token, "other");
    await otherView.attached;
    const otherQuestions = {};
    checks.second = { inOtherWorktree: other.worktree_id === otherTree.id, ready: await answerQuestions(otherView, otherQuestions, 120_000) };
    checks.second.trustAttempts = otherQuestions.trustAttempts;
    checks.second.bothRunning =
      (await api("GET", `/api/v1/sessions/${session.id}`)).status === "running" && (await api("GET", `/api/v1/sessions/${other.id}`)).status === "running";
    checks.second.metrics = await metricsOf(other.id);
    checks.second.firstMetricsMeanwhile = await metricsOf(session.id);
    await otherView.shot("ready");
    await otherView.submit(recipe.exit);
    const otherEnded = await waitUntilExited(other.id, 60_000);
    if (!otherEnded) await api("POST", `/api/v1/sessions/${other.id}/stop`);
    otherView.close();
    checks.independence = {
      secondEnded: otherEnded ? { status: otherEnded.status, exitCode: otherEnded.exit_code ?? null } : "stopped by Agent Bridge",
      firstStillRunning: (await api("GET", `/api/v1/sessions/${session.id}`)).status === "running",
    };
    await terminal.type("qalive");
    await sleep(1500);
    checks.independence.firstTakesKeys = (await terminal.text()).includes("qalive");
    for (let index = 0; index < 6; index++) await terminal.type(BACKSPACE);
    checks.independence.firstMetricsAfter = await metricsOf(session.id);
    result.steps.interface = checks;
  }

  // 5. The end of the run, then a second one.
  const firstRunEnd = await lastSequence(session.id);
  // An agent may put an interrupted prompt back in its input line: clear it first.
  await terminal.type(CLEAR_LINE);
  await terminal.type(CLEAR_LINE);
  await terminal.submit(recipe.exit);
  const exited = await waitUntilExited(session.id, 60_000);
  result.steps.exited = exited
    ? { status: exited.status, exitCode: exited.exit_code ?? null, events: kinds(await events(session.id, firstRunEnd)) }
    : { status: "did not exit within a minute; stopped by Agent Bridge" };
  if (!exited) await api("POST", `/api/v1/sessions/${session.id}/stop`);
  const status = await api("GET", "/api/v1/status");
  result.steps.credentialsAfterFirstRun = status.integrations?.adapter_credentials?.active ?? null;
  result.steps.firstCredentialAfterItsRun = await reportWith(firstCredential);
  terminal.close();

  await api("POST", `/api/v1/sessions/${session.id}/restart`);
  terminal = view(session.id, token, "second");
  await terminal.attached;
  const secondBefore = firstRunEnd;
  result.steps.second = { ready: await answerQuestions(terminal, {}, 120_000) };
  await sleep(5000);
  let secondCredential = null;
  if (recipe.adapter && recipe.probe) {
    secondCredential = await probe(terminal, join(work, "probe-second-run.json"));
    result.steps.second.newCredential = secondCredential ? Boolean(secondCredential.token) && secondCredential.token !== firstCredential?.token && secondCredential.execution !== firstCredential?.execution : null;
    result.steps.second.firstCredentialWhileSecondRuns = await reportWith(firstCredential);
  }
  result.steps.second.events = kinds(await events(session.id, secondBefore));
  result.steps.second.credentialsWhileRunning = (await api("GET", "/api/v1/status")).integrations?.adapter_credentials?.active ?? null;
  const runs = await api("GET", `/api/v1/supervision/sessions/${session.id}/executions`);
  result.steps.second.runs = runs.map((run) => ({ number: run.number, state: run.state, stopReason: run.stop_reason, exitCode: run.exit_code }));

  // 6. The adapter turned off while the agent runs.
  if (recipe.adapter) {
    const disabled = cli(["integrations", "disable", recipe.adapter, "--json"], daemonEnv);
    await sleep(2000);
    result.steps.adapterDisabled = {
      code: disabled.code,
      state: await supervisionRow(session.id),
      credentialsAfter: (await api("GET", "/api/v1/status")).integrations?.adapter_credentials?.active ?? null,
      secondCredentialAfterDisable: await reportWith(secondCredential),
      filesLeft: existsSync(join(data, "adapters", recipe.adapter)) ? readdirSync(join(data, "adapters", recipe.adapter)).filter((name) => name !== "node_modules") : [],
    };
  }
  await terminal.type(CLEAR_LINE);
  await terminal.submit(recipe.exit);
  const secondExit = await waitUntilExited(session.id, 60_000);
  if (!secondExit) await api("POST", `/api/v1/sessions/${session.id}/stop`);
  result.steps.second.exit = secondExit ? { status: secondExit.status } : { status: "stopped by Agent Bridge" };
  terminal.close();

  result.nativeAfter = nativeHashes();
  result.nativeUnchanged = JSON.stringify(result.nativeBefore) === JSON.stringify(result.nativeAfter);
  await sleep(500);
  result.socketCloses = closes;
  return result;
}

let report;
try {
  report = await main();
} catch (error) {
  report = { agent: options.agent, error: String(error?.message ?? error) };
} finally {
  cli(["stop", "--yes"]);
}
const text = `${JSON.stringify(report, null, 2)}\n`;
if (options.out) writeFileSync(options.out, text);
console.log(text);
