#!/usr/bin/env node
// Packages both SDKs as a release ships them, installs each package in a
// project of its own outside this repository, and runs that project against
// a real Agent Bridge. Everything happens in a temporary folder.
//
//   node examples/sdk-consumers/check.mjs path/to/agent-bridge
//
// To check packages already made, such as the ones attached to a release,
// name them in AGENT_BRIDGE_SDK_CRATE and AGENT_BRIDGE_SDK_TGZ. When the SDKs
// and Agent Bridge are of different versions (scripts/sdk-matrix.mjs),
// AGENT_BRIDGE_EXPECT_PRODUCT is the version Agent Bridge reports.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const bin = path.resolve(process.argv[2] ?? "");
if (!process.argv[2] || !fs.existsSync(bin)) {
  console.error("usage: node check.mjs path/to/agent-bridge");
  process.exit(2);
}
const windows = process.platform === "win32";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "ab-sdk-consumers-"));
const data = path.join(work, "data");

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
}

// npm is a batch file on Windows, which only a shell runs; its script is not.
function npm(args, options) {
  return windows
    ? run(process.execPath, [path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args], options)
    : run("npm", args, options);
}

// The Rust SDK as `cargo package` makes it, unpacked like a downloaded crate.
let crate;
if (process.env.AGENT_BRIDGE_SDK_CRATE) {
  crate = path.resolve(process.env.AGENT_BRIDGE_SDK_CRATE);
} else {
  const target = process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR) : path.join(root, "target");
  run("cargo", ["package", "-p", "agent-bridge-sdk", "--allow-dirty", "--no-verify", "--locked"], { cwd: root });
  const made = JSON.parse(run("cargo", ["metadata", "--no-deps", "--format-version", "1"], { cwd: root })).packages.find(
    (item) => item.name === "agent-bridge-sdk",
  ).version;
  crate = path.join(target, "package", `agent-bridge-sdk-${made}.crate`);
}
assert.ok(fs.existsSync(crate), `${crate} does not exist`);
const version = /^agent-bridge-sdk-(.+)\.crate$/.exec(path.basename(crate))?.[1];
assert.ok(version, `${path.basename(crate)} is not named agent-bridge-sdk-<version>.crate`);
const vendor = path.join(work, "vendor");
fs.mkdirSync(vendor);
// The tar of Windows itself: the one Git brings reads C: as a host name.
const tar = windows ? path.join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe") : "tar";
run(tar, ["-xzf", crate, "-C", vendor]);
const rustProject = path.join(work, "rust");
fs.cpSync(path.join(here, "rust"), rustProject, { recursive: true });
const manifest = path.join(rustProject, "Cargo.toml");
const unpacked = path.join(vendor, `agent-bridge-sdk-${version}`).replaceAll("\\", "/");
fs.writeFileSync(
  manifest,
  fs.readFileSync(manifest, "utf8").replace('path = "../../../crates/bridge-sdk"', `path = "${unpacked}"`),
);
fs.copyFileSync(path.join(root, "Cargo.lock"), path.join(rustProject, "Cargo.lock"));
// AGENT_BRIDGE_SDK_CONSUMER_TARGET keeps the consumer's build between runs.
const rustTarget = process.env.AGENT_BRIDGE_SDK_CONSUMER_TARGET
  ? path.resolve(process.env.AGENT_BRIDGE_SDK_CONSUMER_TARGET)
  : path.join(work, "rust-target");
run("cargo", ["build", "--quiet"], {
  cwd: rustProject,
  env: { ...process.env, CARGO_TARGET_DIR: rustTarget },
});
const rustConsumer = path.join(rustTarget, "debug", `agent-bridge-sdk-consumer${windows ? ".exe" : ""}`);

// The TypeScript SDK as `npm pack` makes it, installed from the tarball.
const sdk = path.join(root, "sdk", "typescript");
let tarball;
if (process.env.AGENT_BRIDGE_SDK_TGZ) {
  tarball = path.resolve(process.env.AGENT_BRIDGE_SDK_TGZ);
} else {
  // npm 10 prints a list, npm 11 and later an object keyed by package name.
  const listed = JSON.parse(npm(["pack", "--json", "--pack-destination", work], { cwd: sdk }));
  tarball = path.join(work, (Array.isArray(listed) ? listed[0] : Object.values(listed)[0]).filename);
}
assert.ok(fs.existsSync(tarball), `${tarball} does not exist`);
const tsProject = path.join(work, "typescript");
fs.cpSync(path.join(here, "typescript"), tsProject, { recursive: true });
npm(["install", "--no-audit", "--no-fund", "--ignore-scripts", tarball], { cwd: tsProject });
const installed = JSON.parse(
  fs.readFileSync(path.join(tsProject, "node_modules", "@agent-bridge", "sdk", "package.json"), "utf8"),
);
assert.equal(installed.version, version, "both SDKs carry the same version");
// The consumer is type-checked against the declarations the package ships.
run(process.execPath, [
  path.join(sdk, "node_modules", "typescript", "bin", "tsc"),
  "--noEmit",
  "--allowJs",
  "--checkJs",
  "--module",
  "nodenext",
  "--target",
  "es2022",
  "--strict",
  path.join(tsProject, "index.mjs"),
]);

const port = await new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
const env = { ...process.env, AGENT_BRIDGE_HOME: data, AGENT_BRIDGE_PORT: "" };
const cli = (...args) => run(bin, args, { env });
cli("start", "--port", String(port));
try {
  const created = JSON.parse(cli("token", "create", "--name", "SDK consumers", "--scope", "sessions:read,events:read", "--json"));
  assert.match(created.secret, /^abt_[0-9a-f]{16}_[0-9a-f]{64}$/);
  const consumerEnv = {
    ...process.env,
    AGENT_BRIDGE_URL: `http://127.0.0.1:${port}`,
    AGENT_BRIDGE_TOKEN: created.secret,
  };
  for (const [name, command, args, cwd] of [
    ["rust", rustConsumer, [], rustProject],
    ["typescript", process.execPath, ["index.mjs"], tsProject],
  ]) {
    const summary = JSON.parse(run(command, args, { cwd, env: consumerEnv }));
    assert.equal(summary.sdk, name);
    assert.equal(summary.api_version, "1.1");
    assert.equal(summary.product_version, process.env.AGENT_BRIDGE_EXPECT_PRODUCT || version);
    assert.deepEqual(summary.sessions, []);
    assert.equal(typeof summary.events, "number");
    assert.equal(summary.ready, true, `${name}: the stream starts with ready`);
    assert.equal(summary.projects, "insufficient_scope", `${name}: a scope it lacks is refused`);
    const from = path.basename(name === "rust" ? crate : tarball);
    console.log(`${name} SDK from ${from} against Agent Bridge ${summary.product_version}: ok`);
  }
} finally {
  cli("stop");
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
