#!/usr/bin/env node
// Measures how often a program loses the first key typed shortly after its terminal is resized.
// It starts a private daemon, runs each available shell in a session, and alternates two kinds of
// runs: one that types a probe line without resizing, and one that resizes the PTY, waits
// --delay milliseconds and then types the same kind of line. A run counts as lost when the
// shell never prints the number the line computes, which is what happens when its first key
// is dropped. Only the counts are printed; the shells' screens are not.
//
//   node scripts/resize-probe.mjs [--runs 20] [--delay 50] [--out file.json]
//
// AGENT_BRIDGE_BIN selects the binary (default: target/release under CARGO_TARGET_DIR or the
// repository).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    runs: { type: "string", default: "20" },
    delay: { type: "string", default: "50" },
    out: { type: "string" },
  },
});
const RUNS = Number(options.runs);
const DELAY = Number(options.delay);

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const suffix = process.platform === "win32" ? ".exe" : "";

function binary() {
  if (process.env.AGENT_BRIDGE_BIN) return process.env.AGENT_BRIDGE_BIN;
  for (const target of [
    process.env.CARGO_TARGET_DIR,
    join(root, "target"),
  ].filter(Boolean)) {
    const candidate = join(target, "release", `agent-bridge${suffix}`);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "no release build of agent-bridge; run cargo build --release first",
  );
}

const bridge = binary();
const home = mkdtempSync(join(os.tmpdir(), "agent-bridge-resize-probe-"));
const data = join(home, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
delete env.AGENT_BRIDGE_LOG;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function cli(args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `agent-bridge ${args.join(" ")} failed (${result.status}): ${result.stderr}`,
    );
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

class TerminalClient {
  constructor(sessionId, token) {
    const { port } = daemonInfo();
    this.text = "";
    this.waiters = [];
    this.socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`,
      ["agent-bridge.v1", `auth.${token}`],
    );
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
      this.text = (
        this.text +
        this.decoder.decode(frame.subarray(offset), { stream: true })
      ).slice(-8192);
      this.waiters = this.waiters.filter(({ needle, done }) => {
        if (!this.text.includes(needle)) return true;
        done();
        return false;
      });
    };
  }

  waitFor(needle, timeout) {
    if (this.text.includes(needle)) return Promise.resolve(true);
    return new Promise((done) => {
      const timer = setTimeout(() => done(false), timeout);
      this.waiters.push({
        needle,
        done: () => {
          clearTimeout(timer);
          done(true);
        },
      });
    });
  }

  control(message) {
    this.socket.send(JSON.stringify(message));
  }

  type(text) {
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
        "user.name=Agent Bridge Probe",
        "-c",
        "user.email=probe@agent-bridge.invalid",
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
  writeFileSync(join(repo, "README.md"), "probe\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  return repo;
}

function programs() {
  if (process.platform !== "win32") {
    return [
      {
        id: "bash",
        label: "bash",
        command: "bash",
        args: ["--noprofile", "--norc", "-i"],
        line: bashLine,
      },
    ];
  }
  const gitRoots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA,
  ]
    .filter(Boolean)
    .flatMap((base) => [join(base, "Git"), join(base, "Programs", "Git")]);
  const gitBash = gitRoots
    .map((base) => join(base, "usr", "bin", "bash.exe"))
    .find((path) => existsSync(path));
  const found = [
    {
      id: "cmd",
      label: "cmd.exe (native console)",
      command: "cmd.exe",
      args: ["/Q"],
      line: cmdLine,
    },
    {
      id: "powershell",
      label: "Windows PowerShell (native console)",
      command: "powershell.exe",
      args: ["-NoLogo", "-NoProfile"],
      line: powershellLine,
    },
  ];
  if (gitBash) {
    found.unshift({
      id: "git-bash",
      label: "Git for Windows bash (MSYS2)",
      command: gitBash,
      args: ["--noprofile", "--norc", "-i"],
      line: bashLine,
    });
  }
  return found;
}

function bashLine(value) {
  return `echo $((${value - 1}+1))`;
}

function cmdLine(value) {
  return `set /a ${value - 1}+1`;
}

function powershellLine(value) {
  return `${value - 1}+1`;
}

async function measure(program, project, token) {
  await api("POST", "/api/v1/agents", {
    id: program.id,
    name: program.label,
    command: program.command,
    args: program.args,
  });
  const session = await api("POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: program.id,
    name: program.id,
    cols: 100,
    rows: 30,
  });
  const client = new TerminalClient(session.id, token);
  await client.opened;
  client.control({ type: "take_control" });
  await sleep(1500);
  let value = 70_000;
  const run = async (resize, index) => {
    value += 1;
    if (resize) {
      const wide = index % 2 === 0;
      client.control({
        type: "resize",
        cols: wide ? 100 : 92,
        rows: wide ? 30 : 27,
      });
      await sleep(DELAY);
    }
    client.type(`${program.line(value)}\r`);
    const shown = await client.waitFor(String(value), 3000);
    await sleep(250);
    return shown;
  };
  const ready = await run(false, 0);
  const result = {
    program: program.label,
    ready,
    withoutResize: { runs: 0, lost: 0 },
    afterResize: { runs: 0, lost: 0 },
  };
  if (ready) {
    for (let index = 1; index <= RUNS; index += 1) {
      for (const resize of [false, true]) {
        const bucket = resize ? result.afterResize : result.withoutResize;
        bucket.runs += 1;
        if (!(await run(resize, index))) bucket.lost += 1;
      }
    }
  }
  client.close();
  await api("POST", `/api/v1/sessions/${session.id}/stop`).catch(
    () => undefined,
  );
  return result;
}

async function main() {
  const port = await freePort();
  cli(["start", "--port", String(port)]);
  try {
    const project = await api("POST", "/api/v1/projects", {
      path: gitRepository(),
    });
    const token = await browserToken();
    const version = (await api("GET", "/api/v1/status")).version;
    const results = [];
    for (const program of programs())
      results.push(await measure(program, project, token));
    const report = {
      version,
      platform: `${process.platform}-${process.arch}`,
      os: `${os.type()} ${os.release()}`,
      runs: RUNS,
      delayMs: DELAY,
      results,
    };
    const text = JSON.stringify(report, null, 2);
    if (options.out) writeFileSync(options.out, `${text}\n`);
    console.log(text);
  } finally {
    try {
      cli(["stop", "--yes"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

await main();
