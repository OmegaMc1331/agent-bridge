import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { after, test } from "node:test";
import {
  archiveName,
  checksums,
  folderName,
  hostTarget,
  loadReleaseDir,
  packEntries,
  release,
  sha256,
  standardEntries,
  stubBinary,
  windows,
} from "./fixtures.mjs";
import {
  binaryEnv,
  install,
  installedVersion,
  makeSandbox,
  msys,
  powershell,
  run,
  shell,
  shellPath,
  simulatePlatform,
  uninstall,
} from "./harness.mjs";
import { startServer } from "./server.mjs";

const server = await startServer();
const stubCache = join(tmpdir(), `ab-installer-stubs-${process.pid}`);
after(async () => {
  await server.close();
  rmSync(stubCache, { recursive: true, force: true });
});

const target = msys ? "x86_64-unknown-linux-gnu" : hostTarget();
const candidate = msys ? null : loadReleaseDir(process.env.INSTALLER_CANDIDATE_DIR);
const previous = msys ? null : loadReleaseDir(process.env.INSTALLER_PREVIOUS_DIR);
const realReleases =
  candidate && previous && candidate.assets[archiveName(candidate.tag, target)] && previous.assets[archiveName(previous.tag, target)];
const needsReal = realReleases ? {} : { skip: "INSTALLER_CANDIDATE_DIR and INSTALLER_PREVIOUS_DIR are not set" };
const userPath = powershell && process.env.INSTALLER_TEST_USER_PATH === "1";
const unixOnly = powershell ? { skip: "install.sh only" } : {};
const posixHost = powershell || msys ? { skip: "needs a Linux or macOS host" } : {};
const windowsOnly = powershell ? {} : { skip: "install.ps1 only" };

function prepare(t, label) {
  server.reset();
  const box = makeSandbox(t, label);
  if (msys) {
    simulatePlatform(box, { system: "Linux", machine: "x86_64" });
  }
  return box;
}

function publishStub(tag, options = {}) {
  const binary = stubBinary(stubCache, tag.slice(1), { broken: options.broken });
  server.publish(tag, release(tag, options.target ?? target, binary), {
    prerelease: options.prerelease,
    draft: options.draft,
  });
  return binary;
}

function publishEntries(tag, entries, { sums } = {}) {
  const name = archiveName(tag, target);
  const archive = packEntries(target, entries);
  server.publish(tag, { [name]: archive, SHA256SUMS: sums ?? checksums({ [name]: archive }) });
  return name;
}

function installWith(box, options = {}) {
  const settled = { ...options };
  if (powershell && settled.noModifyPath === undefined) {
    settled.noModifyPath = true;
  }
  return install(box, server, settled);
}

function ok(result) {
  assert.equal(result.code, 0, result.output);
}

function failed(result, pattern, code = 1) {
  assert.equal(result.code, code, result.output);
  assert.match(result.output, pattern);
}

function versionOf(path) {
  return installedVersion(path);
}

function assertNothingInstalled(box, dir = box.defaultDir) {
  assert.equal(existsSync(box.binary(dir)), false, "no binary was installed");
  assertClean(box, dir);
}

function assertClean(box, dir = box.defaultDir) {
  if (existsSync(dir)) {
    const leftovers = readdirSync(dir).filter((name) => /^\.?agent-bridge(\.exe)?\.(new|old)$|install\.lock/.test(name));
    assert.deepEqual(leftovers, [], "no temporary files are left in the install directory");
  }
  const temporary = readdirSync(box.tmp).filter((name) => name.startsWith("agent-bridge-install"));
  assert.deepEqual(temporary, [], "the temporary download directory is removed");
}

function files(dir) {
  const result = {};
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else {
        result[relative(dir, path)] = sha256(readFileSync(path));
      }
    }
  };
  if (existsSync(dir)) {
    walk(dir);
  }
  return result;
}

function seedData(box) {
  mkdirSync(join(box.data, "logs"), { recursive: true });
  writeFileSync(join(box.data, "agent-bridge.db"), "projects, sessions and layouts");
  writeFileSync(join(box.data, "agent-bridge.db.schema-1.1764547200000.backup"), "backup");
  writeFileSync(join(box.data, "logs", "agent-bridge.log"), "log line");
  return files(box.data);
}

test("installs the latest release with a verified checksum", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  const binary = publishStub("v0.2.1");
  const result = await installWith(box);
  ok(result);
  assert.match(result.stdout, /Version: 0\.2\.1/);
  assert.match(result.stdout, /Verifying SHA-256 checksum\.\.\. OK/);
  assert.match(result.stdout, /Agent Bridge 0\.2\.1 installed successfully\./);
  assert.deepEqual(readFileSync(box.binary()), binary);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assert.deepEqual(server.downloads().sort(), [archiveName("v0.2.1", target), "SHA256SUMS"].sort());
  assertClean(box);
});

test("prints help and rejects invalid options", async (t) => {
  const box = prepare(t);
  const help = await installWith(box, { help: true });
  ok(help);
  assert.match(help.output, /Usage/);
  failed(await installWith(box, { version: "1.2" }), /not a version/, 2);
  failed(await installWith(box, { version: "v1.0.0;touch pwned" }), /not a version/, 2);
  failed(await installWith(box, { installDir: "relative/bin" }), /absolute path/, 2);
  failed(await installWith(box, { raw: [powershell ? "-Bogus" : "--bogus"] }), powershell ? /Bogus/ : /unknown option/, 2);
  failed(
    await installWith(box, { env: { AGENT_BRIDGE_INSTALL_TEST_SERVER: "https://example.com" } }),
    /AGENT_BRIDGE_INSTALL_TEST_SERVER/,
    2,
  );
  failed(await installWith(box, { env: { AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH: "maybe" } }), /must be 1 or 0/, 2);
  assert.deepEqual(server.state.requests, []);
  assert.equal(existsSync(box.binary()), false);
});

test("installs a specific version, with or without the v prefix", async (t) => {
  const box = prepare(t);
  const old = publishStub("v0.2.0");
  publishStub("v0.2.1");
  ok(await installWith(box, { version: "v0.2.0" }));
  assert.deepEqual(readFileSync(box.binary()), old);
  const other = prepare(t, "other");
  publishStub("v0.2.0");
  publishStub("v0.2.1");
  ok(await installWith(other, { version: "0.2.0" }));
  assert.equal(versionOf(other.binary()), "agent-bridge 0.2.0");
});

test("reports a release that does not exist", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  failed(await installWith(box, { version: "v9.9.9" }), /release v9\.9\.9 was not found/);
  assertNothingInstalled(box);
  server.reset();
  failed(await installWith(box), /no stable release of Agent Bridge was found/);
  assertNothingInstalled(box);
});

test("skips drafts and pre-releases unless a pre-release is asked for", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  publishStub("v0.3.0-rc.1", { prerelease: true });
  publishStub("v0.4.0", { draft: true });
  ok(await installWith(box));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  const explicit = await installWith(box, { version: "v0.3.0-rc.1" });
  ok(explicit);
  assert.match(explicit.output, /pre-release/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.3.0-rc.1");
  const latest = await installWith(box);
  ok(latest);
  assert.match(latest.output, /newer than the latest stable release \(0\.2\.1\)/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.3.0-rc.1");
  publishStub("v0.3.0");
  const update = await installWith(box);
  ok(update);
  assert.match(update.output, /updated from 0\.3\.0-rc\.1 to 0\.3\.0/);
});

test("does not reinstall the version that is already installed", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  ok(await installWith(box));
  server.state.requests = [];
  const again = await installWith(box);
  ok(again);
  assert.match(again.output, /Agent Bridge 0\.2\.1 is already installed/);
  assert.deepEqual(server.downloads(), []);
});

test("updates an older installation", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  ok(await installWith(box));
  const binary = publishStub("v0.2.1");
  const update = await installWith(box);
  ok(update);
  assert.match(update.output, /Agent Bridge updated from 0\.2\.0 to 0\.2\.1\./);
  assert.deepEqual(readFileSync(box.binary()), binary);
  assertClean(box);
});

test("never downgrades without an explicit request and confirmation", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  const newer = publishStub("v0.2.1");
  ok(await installWith(box));
  server.state.releases = server.state.releases.filter((found) => found.tag === "v0.2.0");
  const implicit = await installWith(box);
  ok(implicit);
  assert.match(implicit.output, /newer than the latest stable release \(0\.2\.0\)/);
  assert.match(implicit.output, /Nothing was changed/);
  assert.deepEqual(readFileSync(box.binary()), newer);
  const refused = await installWith(box, { version: "v0.2.0", nonInteractive: true });
  failed(refused, /database upgrades only go forward[\s\S]*refusing to replace 0\.2\.1 with the older 0\.2\.0/);
  assert.deepEqual(readFileSync(box.binary()), newer);
  const allowed = await installWith(box, { version: "v0.2.0", allowDowngrade: true });
  ok(allowed);
  assert.match(allowed.output, /Agent Bridge 0\.2\.0 installed in place of 0\.2\.1/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.0");
});

test("refuses a checksum that does not match", async (t) => {
  const box = prepare(t);
  const name = archiveName("v0.2.1", target);
  const archive = packEntries(target, standardEntries("v0.2.1", target, stubBinary(stubCache, "0.2.1")));
  server.publish("v0.2.1", { [name]: archive, SHA256SUMS: Buffer.from(`${"0".repeat(64)}  ${name}\n`) });
  failed(await installWith(box), /does not match SHA256SUMS; refusing to install/);
  assertNothingInstalled(box);
});

test("refuses a missing, duplicated or malformed checksum", async (t) => {
  const box = prepare(t);
  const name = archiveName("v0.2.1", target);
  const archive = packEntries(target, standardEntries("v0.2.1", target, stubBinary(stubCache, "0.2.1")));
  const digest = sha256(archive);
  const cases = [
    [`${digest}  agent-bridge-v0.2.1-other-target.tar.gz\n`, /has no entry for/],
    [`${digest}  ${name}\n${digest}  ${name}\n`, /more than once/],
    [`${digest.slice(0, 60)}zzzz  ${name}\n`, /malformed/],
  ];
  for (const [sums, pattern] of cases) {
    server.reset();
    server.publish("v0.2.1", { [name]: archive, SHA256SUMS: Buffer.from(sums) });
    failed(await installWith(box), pattern);
    assertNothingInstalled(box);
  }
  server.reset();
  server.publish("v0.2.1", { [name]: archive });
  failed(await installWith(box), /no SHA256SUMS file; refusing to install without a checksum/);
  assertNothingInstalled(box);
  server.reset();
  server.publish("v0.2.1", { [name]: archive, SHA256SUMS: Buffer.from(`${digest.toUpperCase()}  *${name}\r\n`) });
  ok(await installWith(box));
});

test("refuses a damaged archive even when its checksum matches", async (t) => {
  const box = prepare(t);
  const name = archiveName("v0.2.1", target);
  const archive = Buffer.from("this is not an archive at all ".repeat(40));
  server.publish("v0.2.1", { [name]: archive, SHA256SUMS: checksums({ [name]: archive }) });
  failed(await installWith(box), /is damaged/);
  assertNothingInstalled(box);
});

test("refuses archives with paths outside their folder, links or no binary", async (t) => {
  const box = prepare(t);
  const tag = "v0.2.1";
  const folder = folderName(tag, target);
  const exe = powershell ? "agent-bridge.exe" : "agent-bridge";
  const good = standardEntries(tag, target, stubBinary(stubCache, "0.2.1"));
  const cases = [
    [[...good, { name: `${folder}/../escaped`, type: "file", data: "x" }], /outside its folder/],
    [[...good, { name: "../escaped", type: "file", data: "x" }], /outside its folder/],
    [[...good, { name: "/tmp/escaped-agent-bridge", type: "file", data: "x" }], /outside its folder/],
    [[...good, { name: "other-folder/agent-bridge", type: "file", data: "x" }], /outside its folder/],
    [
      [{ name: `${folder}/`, type: "dir" }, { name: `${folder}/${exe}`, type: "symlink", target: "/bin/sh" }],
      /links/,
    ],
    [good.filter((entry) => !entry.name.endsWith(exe)), /does not contain/],
  ];
  if (!powershell) {
    cases.push([
      [...good, { name: `${folder}/linked`, type: "hardlink", target: `${folder}/README.md` }],
      /links or special files/,
    ]);
  }
  for (const [entries, pattern] of cases) {
    server.reset();
    publishEntries(tag, entries);
    failed(await installWith(box), pattern);
    assertNothingInstalled(box);
    assert.equal(existsSync(join(box.root, "escaped")), false);
  }
});

test("refuses a binary that does not run on this system", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1", { broken: true });
  failed(await installWith(box), /does not run on this system/);
  assertNothingInstalled(box);
});

test("reports HTTP errors from the API and the downloads", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  server.state.apiFault = { status: 500 };
  failed(await installWith(box), /GitHub answered HTTP 500 when asked for the release/);
  server.state.apiFault = null;
  server.state.assetFaults.set(archiveName("v0.2.1", target), { status: 502 });
  failed(await installWith(box), /HTTP 502/);
  server.state.assetFaults = new Map([["SHA256SUMS", { status: 404 }]]);
  failed(await installWith(box), /SHA256SUMS was not found in release v0\.2\.1/);
  assertNothingInstalled(box);
});

test("reports an interrupted download", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  server.state.assetFaults.set(archiveName("v0.2.1", target), { truncate: true });
  failed(await installWith(box), /interrupted/);
  assertNothingInstalled(box);
});

test("falls back to github.com when the API rate limit is reached", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  publishStub("v0.2.1");
  server.state.apiFault = {
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "content-type": "application/json" },
    body: '{"message":"API rate limit exceeded for 127.0.0.1."}',
  };
  const latest = await installWith(box);
  ok(latest);
  assert.match(latest.output, /rate limit is reached/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  const other = prepare(t, "other");
  publishStub("v0.2.0");
  publishStub("v0.2.1");
  server.state.apiFault = { status: 429 };
  ok(await installWith(other, { version: "v0.2.0" }));
  assert.equal(versionOf(other.binary()), "agent-bridge 0.2.0");
});

test("reads pretty-printed release metadata", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  server.state.prettyJson = true;
  ok(await installWith(box));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
});

for (const label of ["dir with spaces", "répertoire ünïcødé 日本"]) {
  test(`installs into a directory named "${label}"`, async (t) => {
    const box = prepare(t);
    publishStub("v0.2.1");
    const dir = join(box.root, label, "bin");
    const result = await installWith(box, { installDir: dir });
    ok(result);
    assert.equal(versionOf(box.binary(dir)), "agent-bridge 0.2.1");
    assertClean(box, dir);
    const removed = await uninstall(box, { installDir: dir });
    ok(removed);
    assert.equal(existsSync(box.binary(dir)), false);
  });
}

test("installs into a custom directory next to other programs", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const dir = join(box.root, "tools");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "other-tool"), "keep me");
  ok(await installWith(box, { installDir: dir }));
  assert.equal(versionOf(box.binary(dir)), "agent-bridge 0.2.1");
  ok(await uninstall(box, { installDir: dir }));
  assert.equal(existsSync(box.binary(dir)), false);
  assert.equal(readFileSync(join(dir, "other-tool"), "utf8"), "keep me");
});

test("puts the previous binary back when the new one fails after replacing it", async (t) => {
  const box = prepare(t);
  const old = publishStub("v0.2.0");
  ok(await installWith(box));
  publishStub("v0.2.1");
  const failAt = powershell ? box.binary() : shellPath(box.binary());
  const result = await installWith(box, { env: { STUB_FAIL_AT: failAt, STUB_FAIL_VERSION: "0.2.1" } });
  failed(result, /did not start; Agent Bridge 0\.2\.0 was restored/);
  assert.deepEqual(readFileSync(box.binary()), old);
  assertClean(box);
  const fresh = prepare(t, "fresh");
  publishStub("v0.2.1");
  const freshFailAt = powershell ? fresh.binary() : shellPath(fresh.binary());
  failed(await installWith(fresh, { env: { STUB_FAIL_AT: freshFailAt, STUB_FAIL_VERSION: "0.2.1" } }), /did not start; it was removed/);
  assertNothingInstalled(fresh);
});

test("refuses to overwrite a file that is not Agent Bridge", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  mkdirSync(box.defaultDir, { recursive: true });
  writeFileSync(box.binary(), "not a program");
  failed(await installWith(box), /does not report an Agent Bridge version/);
  assert.equal(readFileSync(box.binary(), "utf8"), "not a program");
  failed(await uninstall(box), /does not report an Agent Bridge version; not removing it/);
  assert.equal(readFileSync(box.binary(), "utf8"), "not a program");
});

test("refuses a directory it cannot write to, without asking for administrator rights", async (t) => {
  if (msys || (!windows && process.getuid?.() === 0)) {
    t.skip("permissions are not enforced here");
    return;
  }
  const box = prepare(t);
  publishStub("v0.2.1");
  const dir = join(box.root, "locked");
  mkdirSync(dir);
  if (windows) {
    const user = execFileSync("whoami", { encoding: "utf8" }).trim();
    execFileSync("icacls", [dir, "/deny", `${user}:(OI)(CI)(W,D)`], { stdio: "pipe" });
    box.defer(() => execFileSync("icacls", [dir, "/remove:d", user], { stdio: "pipe" }));
  } else {
    chmodSync(dir, 0o555);
    box.defer(() => chmodSync(dir, 0o755));
  }
  const result = await installWith(box, { installDir: dir });
  failed(result, /not writable/);
  assert.doesNotMatch(result.output, /sudo -|Run as administrator/);
  assert.equal(existsSync(box.binary(dir)), false);
});

test("refuses a second installation into the same directory at the same time", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  mkdirSync(box.defaultDir, { recursive: true });
  let unlock;
  if (powershell) {
    const holder = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "$f = [IO.File]::Open($env:LOCK, 'OpenOrCreate', 'ReadWrite', 'None'); [Console]::Out.WriteLine('locked'); [Console]::In.ReadLine() | Out-Null; $f.Dispose()",
      ],
      { env: { ...process.env, LOCK: join(box.defaultDir, ".agent-bridge-install.lock") } },
    );
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    unlock = () => new Promise((resolve) => holder.on("close", resolve).stdin.end("\n"));
  } else {
    const lock = join(box.defaultDir, ".agent-bridge-install.lock");
    const holder = spawn(shell[0], [...shell.slice(1), "-c", 'echo "$$"; read -r line']);
    const pid = await new Promise((resolve) => holder.stdout.once("data", (chunk) => resolve(String(chunk).trim())));
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), `${pid}\n`);
    unlock = async () => {
      await new Promise((resolve) => holder.on("close", resolve).stdin.end("\n"));
      rmSync(lock, { recursive: true });
    };
  }
  failed(await installWith(box), /another installation into .* is in progress/);
  assert.equal(existsSync(box.binary()), false);
  await unlock();
  ok(await installWith(box));
});

test("takes over a lock left by an installer that no longer runs", unixOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const lock = join(box.defaultDir, ".agent-bridge-install.lock");
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, "pid"), "999999\n");
  ok(await installWith(box));
  assert.equal(existsSync(lock), false);
});

test("cleans up when the installer is interrupted", posixHost, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  server.state.assetFaults.set(archiveName("v0.2.1", target), { hold: true });
  let child;
  const pending = install(box, server, {
    group: true,
    onSpawn: (spawned) => {
      child = spawned;
    },
  });
  for (let i = 0; i < 100 && server.state.held.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(server.state.held.length, 1, "the download started");
  process.kill(-child.pid, "SIGINT");
  const result = await pending;
  assert.equal(result.code, 130, result.output);
  assert.doesNotMatch(result.output, /installed successfully/);
  assertNothingInstalled(box);
});

test("selects the archive for each supported platform", unixOnly, async (t) => {
  const platforms = [
    [{ system: "Linux", machine: "x86_64" }, "x86_64-unknown-linux-gnu", /Linux x64/],
    [{ system: "Linux", machine: "aarch64" }, "aarch64-unknown-linux-gnu", /Linux ARM64/],
    [{ system: "Darwin", machine: "arm64" }, "aarch64-apple-darwin", /macOS Apple silicon/],
    [{ system: "Darwin", machine: "x86_64", translated: 0, arm64: 0 }, "x86_64-apple-darwin", /macOS Intel/],
    [{ system: "Darwin", machine: "x86_64" }, "x86_64-apple-darwin", /macOS Intel/],
    [{ system: "Darwin", machine: "x86_64", translated: 1, arm64: 1 }, "aarch64-apple-darwin", /Rosetta/],
  ];
  for (const [platform, expected, label] of platforms) {
    const box = prepare(t, expected);
    simulatePlatform(box, platform);
    publishStub("v0.2.1", { target: expected });
    const result = await installWith(box);
    ok(result);
    assert.match(result.stdout, label);
    assert.match(result.stdout, new RegExp(`\\(${expected}\\)`));
    assert.ok(server.downloads().includes(archiveName("v0.2.1", expected)), server.downloads().join(", "));
    assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  }
});

test("refuses unsupported systems before downloading anything", unixOnly, async (t) => {
  const platforms = [
    [{ system: "Linux", machine: "riscv64" }, /no release for Linux on riscv64/],
    [{ system: "Linux", machine: "armv7l" }, /no release for Linux on armv7l/],
    [{ system: "Linux", machine: "aarch64", longBit: 32 }, /32-bit userland/],
    [{ system: "Linux", machine: "x86_64", glibc: "2.31" }, /needs glibc 2\.35 or newer; this system has glibc 2\.31/],
    [{ system: "Linux", machine: "x86_64", glibc: null, musl: true }, /musl/],
    [{ system: "Darwin", machine: "arm64", macos: "10.15.7" }, /needs macOS 11 or later/],
    [{ system: "FreeBSD", machine: "amd64" }, /no release for FreeBSD/],
    [{ system: "MINGW64_NT-10.0-26200", machine: "x86_64" }, /install\.ps1/],
  ];
  for (const [platform, pattern] of platforms) {
    const box = prepare(t);
    simulatePlatform(box, platform);
    publishStub("v0.2.1");
    failed(await installWith(box), pattern);
    assert.deepEqual(server.state.requests, []);
    assert.equal(existsSync(box.binary()), false);
  }
});

test("refuses Windows on ARM64 and 32-bit Windows", windowsOnly, async (t) => {
  for (const architecture of ["ARM64", "x86"]) {
    const box = prepare(t);
    publishStub("v0.2.1");
    const prelude = `function Get-ItemProperty { [pscustomobject]@{ PROCESSOR_ARCHITECTURE = '${architecture}' } }`;
    failed(
      await installWith(box, { mode: "scriptblock", prelude }),
      new RegExp(`no release for Windows on ${architecture}`),
    );
    assert.deepEqual(server.state.requests, []);
  }
});

test("works through irm | iex and a script block", windowsOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  publishStub("v0.2.1");
  const dir = join(box.root, "iex dir");
  const piped = await install(box, server, {
    mode: "iex",
    env: {
      AGENT_BRIDGE_INSTALL_VERSION: "v0.2.0",
      AGENT_BRIDGE_INSTALL_DIR: dir,
      AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH: "1",
    },
  });
  ok(piped);
  assert.match(piped.output, /Agent Bridge 0\.2\.0 installed successfully/);
  assert.equal(versionOf(box.binary(dir)), "agent-bridge 0.2.0");
  const block = await install(box, server, { mode: "scriptblock", installDir: dir, noModifyPath: true });
  ok(block);
  assert.match(block.output, /updated from 0\.2\.0 to 0\.2\.1/);
  failed(await install(box, server, { mode: "iex", env: { AGENT_BRIDGE_INSTALL_VERSION: "bad" } }), /not a version/, 2);
  failed(await install(box, server, { mode: "scriptblock", raw: ["-Bogus"] }), /Bogus/, 2);
});

test("adds the directory to PATH once, in the startup file of the user's shell", unixOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const dir = join(box.root, "it's here", "bin");
  writeFileSync(join(box.home, ".bashrc"), "export EXISTING=1");
  const first = await installWith(box, { installDir: dir });
  ok(first);
  assert.match(first.output, /Added .* to PATH in ~\/\.bashrc/);
  assert.match(first.output, /Added .* to PATH in ~\/\.profile/);
  assert.match(first.output, /Open a new terminal, or run this command/);
  publishStub("v0.2.2");
  ok(await installWith(box, { installDir: dir }));
  const bashrc = readFileSync(join(box.home, ".bashrc"), "utf8");
  assert.ok(bashrc.startsWith("export EXISTING=1\n"), bashrc);
  assert.equal(bashrc.match(/Added by the Agent Bridge installer/g).length, 1, bashrc);
  const profile = readFileSync(join(box.home, ".profile"), "utf8");
  assert.equal(profile.match(/Added by the Agent Bridge installer/g).length, 1, profile);
  const sourced = await run(shell[0], [...shell.slice(1), "-c", '. "$HOME/.profile"; . "$HOME/.profile"; printf "%s" "$PATH"'], {
    env: binaryEnv(box),
  });
  const entries = sourced.stdout.split(":");
  assert.equal(entries.filter((entry) => entry === shellPath(dir)).length, 1, sourced.stdout);
  ok(await uninstall(box, { installDir: dir }));
  assert.equal(readFileSync(join(box.home, ".bashrc"), "utf8"), "export EXISTING=1\n");
  assert.equal(readFileSync(join(box.home, ".profile"), "utf8"), "");
});

test("uses the startup file of zsh, fish or a POSIX shell", unixOnly, async (t) => {
  const shells = [
    ["/bin/zsh", ".zshrc"],
    ["/usr/bin/fish", join(".config", "fish", "conf.d", "agent-bridge.fish")],
    ["/bin/dash", ".profile"],
  ];
  for (const [loginShell, file] of shells) {
    const box = prepare(t);
    publishStub("v0.2.1");
    ok(await installWith(box, { env: { SHELL: loginShell } }));
    const content = readFileSync(join(box.home, file), "utf8");
    assert.match(content, /Added by the Agent Bridge installer/);
    assert.equal(existsSync(join(box.home, ".bashrc")), false);
    ok(await uninstall(box, { env: { SHELL: loginShell } }));
    assert.equal(existsSync(join(box.home, file)) ? readFileSync(join(box.home, file), "utf8") : "", "");
  }
});

test("updates a startup file through its symbolic link", posixHost, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const real = join(box.root, "dotfiles-bashrc");
  writeFileSync(real, "alias ll='ls -l'\n");
  symlinkSync(real, join(box.home, ".bashrc"));
  ok(await installWith(box));
  assert.match(readFileSync(real, "utf8"), /Added by the Agent Bridge installer/);
  ok(await uninstall(box));
  assert.equal(readFileSync(real, "utf8"), "alias ll='ls -l'\n");
});

test("leaves startup files alone when PATH already has the directory or when asked to", unixOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const active = await installWith(box, { env: { PATH: `${box.defaultDir}${delimiter}${process.env.PATH}` } });
  ok(active);
  assert.match(active.output, /Run agent-bridge to get started\./);
  assert.deepEqual(readdirSync(box.home).filter((name) => name.startsWith(".") && name !== ".local"), []);
  const other = prepare(t, "other");
  publishStub("v0.2.1");
  const manual = await installWith(other, { noModifyPath: true });
  ok(manual);
  assert.match(manual.output, /is not on your PATH/);
  assert.deepEqual(readdirSync(other.home).filter((name) => name.startsWith(".") && name !== ".local"), []);
});

test("adds the directory to the user PATH once and removes it on uninstall", { ...windowsOnly, ...(userPath ? {} : { skip: "set INSTALLER_TEST_USER_PATH=1 to change the user PATH" }) }, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const saved = readUserPath();
  t.after(() => writeUserPath(saved));
  writeUserPath({ value: `${saved.value ? `${saved.value};` : ""}%USERPROFILE%\\ab-marker`, kind: "ExpandString" });
  const first = await installWith(box, { noModifyPath: false });
  ok(first);
  assert.match(first.output, /Added .* to your user PATH/);
  const added = readUserPath();
  assert.equal(added.kind, "ExpandString");
  assert.equal(added.value.split(";").filter((entry) => entry === box.defaultDir).length, 1);
  assert.ok(added.value.includes("%USERPROFILE%\\ab-marker"));
  ok(await installWith(box, { noModifyPath: false }));
  assert.equal(readUserPath().value, added.value);
  ok(await uninstall(box));
  const removed = readUserPath();
  assert.equal(removed.value.includes(box.defaultDir), false);
  assert.ok(removed.value.includes("%USERPROFILE%\\ab-marker"));
  assert.equal(readReceipt(), null);

  const own = prepare(t, "own");
  publishStub("v0.2.1");
  writeUserPath({ value: `${removed.value};${own.defaultDir}`, kind: "ExpandString" });
  const present = await installWith(own, { noModifyPath: false });
  ok(present);
  assert.doesNotMatch(present.output, /Added .* to your user PATH/);
  ok(await uninstall(own));
  assert.ok(readUserPath().value.includes(own.defaultDir), "a PATH entry the installer did not add is kept");
});

function readUserPath() {
  const script =
    "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); if ($k.GetValueNames() -contains 'Path') { $v = $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $kind = [string]$k.GetValueKind('Path') } else { $v = $null; $kind = 'None' }; ConvertTo-Json -Compress @{ value = $v; kind = $kind }";
  return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }));
}

function writeUserPath({ value, kind }) {
  const script =
    "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); if ($env:AB_KIND -eq 'None') { $k.DeleteValue('Path', $false) } else { $k.SetValue('Path', $env:AB_VALUE, $env:AB_KIND) }; $k.Close()";
  execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    env: { ...process.env, AB_VALUE: value ?? "", AB_KIND: kind },
  });
}

function readReceipt() {
  const script =
    "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\AgentBridge\\Installer'); if ($k) { ConvertTo-Json -Compress @($k.GetValue('PathEntries')) } else { 'null' }";
  return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }));
}

test("uninstalls, keeps user data and can install again", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const data = seedData(box);
  ok(await installWith(box));
  const removed = await uninstall(box);
  ok(removed);
  assert.match(removed.output, /Agent Bridge 0\.2\.1 was uninstalled/);
  assert.match(removed.output, /kept in/);
  assert.equal(existsSync(box.binary()), false);
  assert.deepEqual(files(box.data), data);
  const again = await uninstall(box);
  ok(again);
  assert.match(again.output, /not installed in/);
  ok(await installWith(box));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assert.deepEqual(files(box.data), data);
});

async function cli(box, binary, args, env = {}) {
  return run(binary, args, { env: binaryEnv(box, env), timeout: 90_000 });
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function preferences(home, patch) {
  const info = JSON.parse(readFileSync(join(home, "daemon.json"), "utf8"));
  const response = await fetch(`http://127.0.0.1:${info.port}/api/v1/preferences`, {
    method: patch ? "PATCH" : "GET",
    headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
    body: patch ? JSON.stringify(patch) : undefined,
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

function publishReal() {
  server.publish(previous.tag, previous.assets);
  server.publish(candidate.tag, candidate.assets);
}

test("installs the release candidate, which starts and stops", needsReal, async (t) => {
  const box = prepare(t);
  publishReal();
  const result = await installWith(box);
  ok(result);
  assert.match(result.output, new RegExp(`Agent Bridge ${candidate.version} installed successfully`));
  const binary = box.binary();
  assert.equal((await cli(box, binary, ["--version"])).stdout.trim(), `agent-bridge ${candidate.version}`);
  const port = await freePort();
  ok(await cli(box, binary, ["start", "--port", String(port)]));
  box.defer(() => cli(box, binary, ["stop", "--yes"]));
  const status = JSON.parse((await cli(box, binary, ["status", "--json"])).stdout);
  assert.equal(status.running, true);
  assert.equal(status.version, candidate.version);
  const health = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
  assert.equal(health.status, 200);
  ok(await cli(box, binary, ["stop", "--yes"]));
  assert.equal((await cli(box, binary, ["status"])).code, 3);
});

test("updates the published v0.2.0 and keeps every piece of user data", needsReal, async (t) => {
  const box = prepare(t);
  publishReal();
  ok(await installWith(box, { version: previous.tag }));
  const binary = box.binary();
  assert.equal((await cli(box, binary, ["--version"])).stdout.trim(), `agent-bridge ${previous.version}`);
  const port = await freePort();
  ok(await cli(box, binary, ["start", "--port", String(port)]));
  const changed = await preferences(box.data, { confirm_before_stop: false });
  assert.equal(changed.confirm_before_stop, false);
  ok(await cli(box, binary, ["stop", "--yes"]));
  const before = files(box.data);
  const ignored = (name) => name.startsWith("logs") || name === "daemon.json" || name === "daemon.lock";
  const kept = Object.fromEntries(Object.entries(before).filter(([name]) => !ignored(name)));
  assert.ok(Object.keys(kept).includes("agent-bridge.db"), Object.keys(before).join(", "));

  const update = await installWith(box);
  ok(update);
  assert.match(update.output, new RegExp(`updated from ${previous.version} to ${candidate.version}`));
  const remaining = Object.fromEntries(Object.entries(files(box.data)).filter(([name]) => !ignored(name)));
  assert.deepEqual(remaining, kept, "the installer did not touch the data directory");

  ok(await cli(box, binary, ["start", "--port", String(port)]));
  box.defer(() => cli(box, binary, ["stop", "--yes"]));
  const status = JSON.parse((await cli(box, binary, ["status", "--json"])).stdout);
  assert.equal(status.version, candidate.version);
  assert.equal((await preferences(box.data)).confirm_before_stop, false);
  ok(await cli(box, binary, ["stop", "--yes"]));
});

test("never replaces or stops a running Agent Bridge", needsReal, async (t) => {
  const box = prepare(t);
  publishReal();
  ok(await installWith(box, { version: previous.tag }));
  const binary = box.binary();
  const original = readFileSync(binary);
  const port = await freePort();
  ok(await cli(box, binary, ["start", "--port", String(port)]));
  box.defer(() => cli(box, binary, ["stop", "--yes"]));
  const before = JSON.parse((await cli(box, binary, ["status", "--json"])).stdout);

  const refused = await installWith(box);
  failed(refused, /Agent Bridge is currently running\.[\s\S]*Stop your active sessions and run:[\s\S]*stop[\s\S]*Then run the installer again\./);
  assert.deepEqual(readFileSync(binary), original);
  const still = JSON.parse((await cli(box, binary, ["status", "--json"])).stdout);
  assert.equal(still.pid, before.pid);
  failed(await uninstall(box), /Agent Bridge is currently running/);
  assert.deepEqual(readFileSync(binary), original);

  ok(await cli(box, binary, ["stop", "--yes"]));
  ok(await installWith(box));
  assert.equal((await cli(box, binary, ["--version"])).stdout.trim(), `agent-bridge ${candidate.version}`);
});

test("finds a running Agent Bridge started with another AGENT_BRIDGE_HOME and port", needsReal, async (t) => {
  const box = prepare(t);
  publishReal();
  ok(await installWith(box, { version: previous.tag }));
  const binary = box.binary();
  const original = readFileSync(binary);
  const otherHome = join(box.root, "other home");
  const env = { AGENT_BRIDGE_HOME: otherHome, AGENT_BRIDGE_PORT: String(await freePort()) };
  ok(await cli(box, binary, ["start"], env));
  box.defer(() => cli(box, binary, ["stop", "--yes"], env));

  const elsewhere = await installWith(box);
  failed(elsewhere, /Agent Bridge is currently running from .* \(process \d+\)/);
  assert.deepEqual(readFileSync(binary), original);
  failed(await installWith(box, { env }), /Agent Bridge is currently running\./);
  failed(await uninstall(box), /currently running from/);
  assert.deepEqual(readFileSync(binary), original);

  ok(await cli(box, binary, ["stop", "--yes"], env));
  ok(await installWith(box));
  ok(await uninstall(box));
  assert.equal(existsSync(binary), false);
});
