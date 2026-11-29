#!/usr/bin/env node
// Clones a remote Git repository through Agent Bridge's API, then uses the clone: runs
// `git log` as an agent session in it and checks that the session ran in the clone and printed
// the clone's history.
//
//   node scripts/clone-check.mjs [--url https://github.com/OmegaMc1331/agent-bridge.git]
//
// AGENT_BRIDGE_BIN selects the binary (default: target/release, then target/debug).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    url: {
      type: "string",
      default: "https://github.com/OmegaMc1331/agent-bridge.git",
    },
  },
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { Terminal } = require("@xterm/headless");
const suffix = process.platform === "win32" ? ".exe" : "";

function binary() {
  if (process.env.AGENT_BRIDGE_BIN)
    return resolve(process.env.AGENT_BRIDGE_BIN);
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(
    Boolean,
  );
  for (const profile of ["release", "debug"]) {
    for (const target of targets) {
      const candidate = join(target, profile, `agent-bridge${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    "no build of agent-bridge; run cargo build --release -p agent-bridge first",
  );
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

const bridge = binary();
const port = await freePort();
const home = realpathSync.native(
  mkdtempSync(join(os.tmpdir(), "agent-bridge-clone-")),
);
const data = join(home, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
const run = (...args) =>
  spawnSync(bridge, args, { env, encoding: "utf8", timeout: 60_000 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const report = (line) => console.log(line);
let token = "";

async function api(method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function screenLines(id) {
  const terminal = new Terminal({
    cols: 200,
    rows: 60,
    allowProposedApi: true,
  });
  const writes = [];
  await new Promise((done, fail) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws/v1/sessions/${id}`,
      ["agent-bridge.v1", `auth.${token}`],
    );
    socket.binaryType = "arraybuffer";
    socket.onerror = () => fail(new Error("terminal socket failed"));
    socket.onclose = () => done();
    socket.onmessage = (event) => {
      if (typeof event.data === "string") return;
      const view = new DataView(event.data);
      const type = view.getUint8(0);
      if (type === 2) {
        const cols = view.getUint16(9);
        const rows = view.getUint16(11);
        writes.push(
          new Promise((ready) =>
            terminal.write("", () => {
              terminal.reset();
              terminal.resize(cols, rows);
              ready();
            }),
          ),
        );
        writes.push(
          new Promise((ready) =>
            terminal.write(new Uint8Array(event.data, 13), ready),
          ),
        );
      } else if (type === 1) {
        writes.push(
          new Promise((ready) =>
            terminal.write(new Uint8Array(event.data, 9), ready),
          ),
        );
      }
    };
  });
  await Promise.all(writes);
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let index = 0; index < buffer.length; index++) {
    lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
  }
  terminal.dispose();
  return lines;
}

let failed = false;
const check = (ok, line) => {
  if (!ok) failed = true;
  report(`${ok ? "ok  " : "FAIL"} ${line}`);
};

try {
  const started = run("start", "--port", String(port));
  if (started.status !== 0)
    throw new Error(`agent-bridge start failed: ${started.stderr}`);
  token = JSON.parse(readFileSync(join(data, "daemon.json"), "utf8")).token;

  const began = Date.now();
  const clone = await api("POST", "/api/v1/projects/clone", {
    url: options.url,
    parent: home,
    name: "cloned",
  });
  check(
    clone.status === 201,
    `clone of ${options.url}: HTTP ${clone.status} in ${Date.now() - began} ms`,
  );
  if (clone.status !== 201) throw new Error(JSON.stringify(clone.body));
  const project = clone.body;
  const head = spawnSync(
    "git",
    ["-C", project.path, "rev-parse", "--short", "HEAD"],
    { encoding: "utf8" },
  );
  check(
    head.status === 0,
    `the clone is a working tree on branch ${project.git.branch}, HEAD ${head.stdout.trim()}`,
  );
  const remote = project.remote_url ?? project.git?.remote_url ?? "";
  check(
    remote.replace(/\.git$/, "") === options.url.replace(/\.git$/, ""),
    `the project records its remote: ${remote}`,
  );

  const profile = await api("POST", "/api/v1/agents", {
    id: "clone-check-git-log",
    name: "Git log (clone check)",
    command: "git",
    args: ["--no-pager", "log", "--oneline", "-n", "3"],
  });
  if (profile.status !== 201) throw new Error(JSON.stringify(profile.body));
  const session = await api("POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: "clone-check-git-log",
    cols: 120,
    rows: 20,
  });
  check(
    session.status === 201 && session.body.cwd === project.path,
    "a session started in the clone's folder",
  );
  let current = session.body;
  for (
    let i = 0;
    i < 100 && current.status !== "exited" && current.status !== "failed";
    i++
  ) {
    await sleep(200);
    current = (await api("GET", `/api/v1/sessions/${current.id}`)).body;
  }
  check(
    current.status === "exited" && current.exit_code === 0,
    `the session ended: ${current.status}, exit code ${current.exit_code}`,
  );
  const expected = spawnSync(
    "git",
    ["-C", project.path, "log", "--oneline", "-n", "3", "--format=%h"],
    {
      encoding: "utf8",
    },
  )
    .stdout.trim()
    .split("\n");
  const lines = await screenLines(current.id);
  const shown = lines
    .map((line) => line.trim().split(" ")[0])
    .filter((word) => expected.includes(word));
  check(
    expected.length > 0 && expected.every((hash) => shown.includes(hash)),
    `its terminal shows the clone's last ${expected.length} commits (${expected.join(", ")})`,
  );
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  report(`agent-bridge stop --yes: exit ${run("stop", "--yes").status}`);
  rmSync(home, { recursive: true, force: true });
}
report(failed ? "FAILED" : "PASSED");
process.exitCode = failed ? 1 : 0;
