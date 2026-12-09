#!/usr/bin/env node
// Runs every SDK package against every Agent Bridge binary given (RC-F06 of the v1.0.0-rc.1
// qualification) and prints the matrix as JSON.
//
//   node scripts/sdk-matrix.mjs --daemon path/to/agent-bridge [--daemon …] --sdk folder [--sdk …]
//
// Each --sdk folder holds one agent-bridge-sdk-<version>.crate and one agent-bridge-sdk-<version>.tgz,
// such as those attached to a release (check them against its SHA256SUMS first).
//
// For each pair:
// - `examples/sdk-consumers/check.mjs` builds the Rust and TypeScript consumers against the packages
//   and runs them with a token limited by scope only: version, sessions, events, the stream and a
//   refused scope.
// - The TypeScript SDK then reads events with a token limited to one project. The integration API
//   answers version 1.0 requests from such tokens with `400 api_version_required`; SDKs from v0.5.1
//   on ask for 1.1.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const daemons = [];
const sdks = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const value = argv[i + 1];
  if (argv[i] === "--daemon" && value) daemons.push(path.resolve(value));
  else if (argv[i] === "--sdk" && value) sdks.push(path.resolve(value));
  else {
    console.error("usage: node scripts/sdk-matrix.mjs --daemon path/to/agent-bridge [...] --sdk folder [...]");
    process.exit(2);
  }
}
if (daemons.length === 0 || sdks.length === 0) {
  console.error("give at least one --daemon and one --sdk");
  process.exit(2);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
}
function npm(args, options) {
  return windows
    ? run(process.execPath, [path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args], options)
    : run("npm", args, options);
}
function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
function packages(folder) {
  const names = fs.readdirSync(folder);
  const crate = names.find((name) => /^agent-bridge-sdk-.+\.crate$/.test(name));
  const tgz = names.find((name) => /^agent-bridge-sdk-.+\.tgz$/.test(name));
  assert.ok(crate && tgz, `${folder} needs one .crate and one .tgz`);
  const version = /^agent-bridge-sdk-(.+)\.crate$/.exec(crate)[1];
  assert.equal(tgz, `agent-bridge-sdk-${version}.tgz`, "the two packages carry the same version");
  return { version, crate: path.join(folder, crate), tgz: path.join(folder, tgz) };
}
const below = (version, than) => {
  const parse = (text) => text.split(/[.-]/).slice(0, 3).map(Number);
  const [a, b] = [parse(version), parse(than)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};

const LIMITED = `// @ts-check
import { AgentBridgeClient, AgentBridgeError } from "@agent-bridge/sdk";
const client = AgentBridgeClient.fromEnvironment();
try {
  const page = await client.events({}, { latest: true }, 10);
  console.log(JSON.stringify({ events: "ok", count: page.events.length }));
} catch (error) {
  console.log(JSON.stringify({ events: error instanceof AgentBridgeError ? (error.code ?? error.kind) : String(error), message: String(error.message ?? error) }));
}
`;

async function limited(daemon, sdk) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ab-sdk-limited-"));
  try {
    const project = path.join(work, "project");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "limited", private: true, type: "module" }));
    fs.writeFileSync(path.join(project, "limited.mjs"), LIMITED);
    npm(["install", "--no-audit", "--no-fund", "--ignore-scripts", sdk.tgz], { cwd: project });
    const repo = path.join(work, "repo");
    fs.mkdirSync(repo);
    const git = (...args) => run("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@agent-bridge.invalid", "-c", "commit.gpgsign=false", "-C", repo, ...args]);
    git("init", "--quiet");
    fs.writeFileSync(path.join(repo, "README.md"), "fixture\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "init");
    const data = path.join(work, "data");
    const env = { ...process.env, AGENT_BRIDGE_HOME: data, AGENT_BRIDGE_PORT: "" };
    const port = await freePort();
    run(daemon.bin, ["start", "--port", String(port)], { env });
    try {
      const owner = JSON.parse(fs.readFileSync(path.join(data, "daemon.json"), "utf8")).token;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/projects`, {
        method: "POST",
        headers: { Authorization: `Bearer ${owner}`, "Content-Type": "application/json" },
        body: JSON.stringify({ path: repo }),
      });
      assert.equal(response.status, 201, await response.clone().text());
      const { id } = await response.json();
      const created = JSON.parse(
        run(daemon.bin, ["token", "create", "--name", "Limited", "--scope", "events:read", "--project", id, "--json"], { env }),
      );
      const said = JSON.parse(
        run(process.execPath, ["limited.mjs"], {
          cwd: project,
          env: { ...process.env, AGENT_BRIDGE_URL: `http://127.0.0.1:${port}`, AGENT_BRIDGE_TOKEN: created.secret },
        }),
      );
      return said;
    } finally {
      run(daemon.bin, ["stop"], { env });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

const results = [];
const consumers = fs.mkdtempSync(path.join(os.tmpdir(), "ab-sdk-matrix-targets-"));
for (const bin of daemons) {
  const daemon = { bin, version: run(bin, ["--version"]).trim().replace(/^agent-bridge /, "") };
  for (const folder of sdks) {
    const sdk = packages(folder);
    const row = { sdk: sdk.version, daemon: daemon.version };
    try {
      const output = run(process.execPath, [path.join(root, "examples", "sdk-consumers", "check.mjs"), bin], {
        env: {
          ...process.env,
          AGENT_BRIDGE_SDK_CRATE: sdk.crate,
          AGENT_BRIDGE_SDK_TGZ: sdk.tgz,
          AGENT_BRIDGE_EXPECT_PRODUCT: daemon.version,
          AGENT_BRIDGE_SDK_CONSUMER_TARGET: path.join(consumers, sdk.version),
        },
      });
      row.scoped = output.trim().split("\n").filter((line) => line.endsWith(": ok")).length === 2 ? "pass" : `unexpected: ${output}`;
    } catch (error) {
      row.scoped = `fail: ${String(error.stderr ?? error.message).trim().split("\n").slice(-6).join(" | ")}`;
    }
    try {
      const said = await limited(daemon, sdk);
      const expected = below(sdk.version, "0.5.1") ? "api_version_required" : "ok";
      row.limited_to_a_project = said.events === expected ? `pass (${said.events})` : `fail: expected ${expected}, got ${JSON.stringify(said)}`;
    } catch (error) {
      row.limited_to_a_project = `fail: ${String(error.stderr ?? error.message).trim().split("\n").slice(-6).join(" | ")}`;
    }
    console.error(JSON.stringify(row));
    results.push(row);
  }
}
fs.rmSync(consumers, { recursive: true, force: true, maxRetries: 5 });
console.log(JSON.stringify({ platform: `${process.platform}-${process.arch}`, results }, null, 2));
process.exitCode = results.every((row) => row.scoped === "pass" && row.limited_to_a_project.startsWith("pass")) ? 0 : 1;
