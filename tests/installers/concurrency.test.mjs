import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { arm, binaryEnv, install, match, msys, powershell, run, shellPath, uninstall } from "./harness.mjs";
import {
  assertClean,
  deadOwner,
  failed,
  findFile,
  holdLock,
  holdPathMutex,
  installWith,
  journalName,
  lockName,
  names,
  ok,
  posixHost,
  prepare,
  publishStub,
  readUserPath,
  seedData,
  files,
  server,
  snapshot,
  started,
  stub,
  unixOnly,
  userPath,
  versionOf,
  windowsOnly,
  writeUserPath,
} from "./suite.mjs";
import { sha256 } from "./fixtures.mjs";

const busy = /another installer or uninstaller is working on/;
const startResolution = 1_100;

function stagedCheck(box, version, dir = box.defaultDir) {
  return arm(box, "version", version, match("dir", dir));
}

function replacedCheck(box, version, dir = box.defaultDir) {
  return arm(box, "version", version, match("path", box.binary(dir)));
}

async function installed(box, tag) {
  publishStub(tag);
  ok(await installWith(box, { version: tag }));
}

test("TC-01: a second installation into the same directory is refused while one is working", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  publishStub("v0.2.1");
  const gate = stagedCheck(box, "0.2.1");
  const first = installWith(box);
  await gate.reached();
  const during = snapshot(box.defaultDir);
  assert.ok(findFile(box.defaultDir, names.staged), "the first installation has staged its binary");
  failed(await installWith(box), busy);
  failed(await installWith(box, { version: "v0.2.0", allowDowngrade: true }), busy);
  assert.deepEqual(snapshot(box.defaultDir), during, "the refused installations changed nothing");
  gate.release();
  ok(await first);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assertClean(box);
});

test("TC-01: two updates started together end with one complete installation", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  publishStub("v0.2.1");
  const results = await Promise.all([
    installWith(box, { verbose: true }),
    installWith(box, { verbose: true }),
  ]);
  const outputs = results.map((result, index) => `installer ${index + 1}:\n${result.output}`).join("\n");
  for (const result of results) {
    assert.ok(result.code === 0 || busy.test(result.output), outputs);
  }
  assert.ok(results.some((result) => result.code === 0));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assertClean(box);
});

test("TC-02: an uninstallation during an installation is refused and removes nothing", async (t) => {
  for (const point of ["staged", "replaced"]) {
    const box = prepare(t, point);
    publishStub("v0.2.1");
    const data = seedData(box);
    const gate = point === "staged" ? stagedCheck(box, "0.2.1") : replacedCheck(box, "0.2.1");
    const first = installWith(box);
    await gate.reached();
    const during = snapshot(box.defaultDir);
    assert.ok(existsSync(join(box.defaultDir, journalName)), "the installation is journaled");
    failed(await uninstall(box), busy);
    assert.deepEqual(
      snapshot(box.defaultDir),
      during,
      `the uninstaller left the ${point} installation alone`,
    );
    gate.release();
    ok(await first);
    assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
    assertClean(box);
    ok(await uninstall(box));
    assert.equal(existsSync(box.binary()), false);
    assert.deepEqual(files(box.data), data);
  }
});

test("TC-02: a second uninstallation during an uninstallation is refused", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.1");
  const data = seedData(box);
  const gate = replacedCheck(box, "0.2.1");
  const first = uninstall(box);
  await gate.reached();
  const during = snapshot(box.defaultDir);
  failed(await uninstall(box), busy);
  assert.deepEqual(snapshot(box.defaultDir), during);
  gate.release();
  ok(await first);
  assert.equal(existsSync(box.binary()), false);
  ok(await uninstall(box));
  assertClean(box);
  assert.deepEqual(files(box.data), data);
});

test("TC-03: an uninstallation during an update keeps the backup of the previous version", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  const old = readFileSync(box.binary());
  publishStub("v0.2.1");
  const gate = replacedCheck(box, "0.2.1");
  const update = installWith(box);
  await gate.reached();
  const backup = findFile(box.defaultDir, names.backup);
  assert.ok(backup, "the update has a backup");
  assert.deepEqual(readFileSync(join(box.defaultDir, backup)), old);
  failed(await uninstall(box), busy);
  assert.deepEqual(readFileSync(join(box.defaultDir, backup)), old, "the backup is untouched");
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  gate.release();
  ok(await update);
  assertClean(box);
  ok(await uninstall(box));
  assert.equal(existsSync(box.binary()), false);
  assertClean(box);
});

test("TC-04: the installed version is read again once the lock is held", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  publishStub("v0.3.0", { prerelease: true });
  publishStub("v0.2.1");
  const metadata = server.gate("api");
  const latest = installWith(box);
  await metadata.reached;
  ok(await installWith(box, { version: "v0.3.0" }));
  metadata.open();
  const result = await latest;
  ok(result);
  assert.match(result.output, /0\.3\.0 is installed in .*newer than the latest stable release \(0\.2\.1\)/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.3.0");
  assertClean(box);
});

test("TC-04: an installation that has read the installed version keeps others out until it acts on it", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  publishStub("v0.3.0");
  publishStub("v0.2.1");
  const check = arm(box, "status", "0.2.0", match("path", box.binary()));
  const latest = installWith(box);
  await check.reached();
  failed(await installWith(box, { version: "v0.3.0" }), busy);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.0");
  check.release();
  const result = await latest;
  ok(result);
  assert.match(result.output, /updated from 0\.2\.0 to 0\.2\.1/);
  ok(await installWith(box, { version: "v0.3.0" }));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.3.0");
  assertClean(box);
});

test("TC-04: an explicit older version asks again after another installation finished", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  publishStub("v0.3.0");
  publishStub("v0.2.1");
  const metadata = server.gate("api");
  const older = installWith(box, { version: "v0.2.1", nonInteractive: true });
  await metadata.reached;
  ok(await installWith(box, { version: "v0.3.0" }));
  metadata.open();
  failed(await older, /refusing to replace 0\.3\.0 with the older 0\.2\.1/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.3.0");
  assertClean(box);
});

function aliases(box, dir) {
  const list = [];
  if (powershell) {
    list.push(
      dir.toUpperCase(),
      `${dir}\\`,
      dir.replaceAll("\\", "/"),
      `${dir}\\..\\${dir.split("\\").pop()}`,
    );
    const junction = join(box.root, "junction");
    symlinkSync(dir, junction, "junction");
    list.push(junction);
  } else {
    const unix = shellPath(dir);
    list.push(`${unix}//`, `${unix}/.`, `${unix}/../${unix.split("/").pop()}`);
    if (!msys) {
      const link = join(box.root, "link");
      symlinkSync(dir, link);
      list.push(link);
      const parent = join(box.root, "parent-link");
      symlinkSync(join(dir, ".."), parent);
      list.push(join(parent, dir.split("/").pop()));
    }
  }
  return list;
}

test("TC-05: another spelling of the same directory cannot start a second transaction", async (t) => {
  const box = prepare(t);
  const dir = join(box.root, "Agent Bridge ünïcødé", "bin");
  mkdirSync(dir, { recursive: true });
  publishStub("v0.2.1");
  const gate = stagedCheck(box, "0.2.1", dir);
  const first = installWith(box, { installDir: dir });
  await gate.reached();
  const during = snapshot(dir);
  for (const alias of aliases(box, dir)) {
    failed(await installWith(box, { installDir: alias }), busy);
    failed(await uninstall(box, { installDir: alias }), busy);
  }
  assert.deepEqual(snapshot(dir), during);
  gate.release();
  ok(await first);
  assert.equal(versionOf(box.binary(dir)), "agent-bridge 0.2.1");
  assertClean(box, dir);
});

test(
  "TC-06: installations into other directories never lose lines of a shared startup file",
  unixOnly,
  async (t) => {
    const box = prepare(t);
    publishStub("v0.2.1");
    const first = join(box.root, "first");
    const second = join(box.root, "second");
    const rc = join(box.home, ".bashrc");
    writeFileSync(rc, "# my settings\nexport EDITOR=vi\n");
    ok(await installWith(box, { installDir: second }));
    const withSecond = readFileSync(rc, "utf8");
    assert.ok(withSecond.includes(shellPath(second)));
    const lock = await holdLock(box, join(box.home, ".agent-bridge-path.lock"));
    box.defer(() => lock.release());
    const adding = started((options) => install(box, server, { ...options, installDir: first }));
    const removing = started((options) => uninstall(box, { ...options, installDir: second }));
    await adding.until(/Updating PATH/);
    await removing.until(/Removing .*OK/);
    assert.equal(
      readFileSync(rc, "utf8"),
      withSecond,
      "nothing writes the startup file while its lock is held",
    );
    await lock.release();
    ok(await adding.result);
    ok(await removing.result);
    const final = readFileSync(rc, "utf8");
    assert.ok(final.startsWith("# my settings\nexport EDITOR=vi\n"), final);
    assert.equal(final.split("\n").filter((line) => line.includes(shellPath(first))).length, 1, final);
    assert.equal(final.includes(shellPath(second)), false, final);
    assertClean(box, first);
  },
);

test(
  "TC-06: installations into other directories never lose entries of the user PATH",
  { ...windowsOnly, ...(userPath ? {} : { skip: "set INSTALLER_TEST_USER_PATH=1 to change the user PATH" }) },
  async (t) => {
    const box = prepare(t);
    publishStub("v0.2.1");
    const saved = readUserPath();
    t.after(() => writeUserPath(saved));
    const marker = "%USERPROFILE%\\ab-marker";
    writeUserPath({ value: `${saved.value ? `${saved.value};` : ""}${marker}`, kind: "ExpandString" });
    const first = join(box.root, "first");
    const second = join(box.root, "second");
    ok(await installWith(box, { installDir: second, noModifyPath: false }));
    const withSecond = readUserPath();
    assert.ok(withSecond.value.split(";").includes(second));
    const mutex = await holdPathMutex();
    box.defer(() => mutex.release());
    const adding = started((options) => install(box, server, { ...options, installDir: first }));
    const removing = started((options) => uninstall(box, { ...options, installDir: second }));
    await adding.until(/Installing to .*OK/);
    await removing.until(/Removing .*OK/);
    assert.deepEqual(readUserPath(), withSecond, "nothing writes the user PATH while it is locked");
    await mutex.release();
    ok(await adding.result);
    ok(await removing.result);
    const final = readUserPath();
    assert.equal(final.kind, "ExpandString");
    const entries = final.value.split(";");
    assert.ok(entries.includes(marker), final.value);
    assert.equal(entries.filter((entry) => entry === first).length, 1, final.value);
    assert.equal(entries.includes(second), false, final.value);
    ok(await uninstall(box, { installDir: first }));
    assert.equal(readUserPath().value, `${saved.value ? `${saved.value};` : ""}${marker}`);
  },
);

test("TC-07: a lock left by an installer that no longer runs is taken over", unixOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const lock = join(box.defaultDir, lockName);
  deadOwner(box, lock);
  const result = await installWith(box, { verbose: true });
  ok(result);
  assert.match(result.output, /took over .* which no longer runs/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assertClean(box);
});

test(
  "TC-07: a lock whose process number was reused by another program is taken over",
  posixHost,
  async (t) => {
    const box = prepare(t);
    publishStub("v0.2.1");
    const lock = join(box.defaultDir, lockName);
    deadOwner(box, lock);
    await new Promise((resolve) => setTimeout(resolve, startResolution));
    const other = await holdLock(box, join(box.root, "other.lock"));
    box.defer(() => other.release());
    const record = readFileSync(join(lock, "owner"), "utf8").replace(/^pid=.*$/m, `pid=${other.pid}`);
    writeFileSync(join(lock, "owner"), record);
    ok(await installWith(box));
    assertClean(box);
  },
);

test("TC-07: a lock file left on Windows does not block the next installation", windowsOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  mkdirSync(box.defaultDir, { recursive: true });
  writeFileSync(join(box.defaultDir, lockName), "left behind");
  ok(await installWith(box));
  assertClean(box);
});

test("TC-08: a lock held by a running operation is never removed", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  mkdirSync(box.defaultDir, { recursive: true });
  const lock = await holdLock(box, join(box.defaultDir, lockName));
  box.defer(() => lock.release());
  const before = snapshot(box.defaultDir);
  failed(await installWith(box), busy);
  failed(await uninstall(box), busy);
  assert.deepEqual(snapshot(box.defaultDir), before);
  await lock.release();
  ok(await installWith(box));
  assertClean(box);
});

test("TC-08: a lock whose owner cannot be identified is reported and kept", unixOnly, async (t) => {
  const cases = {
    damaged: (box, lock) => writeFileSync(join(lock, "owner"), "not a lock record\n"),
    "another machine": (box, lock) => {
      deadOwner(box, lock);
      const record = readFileSync(join(lock, "owner"), "utf8").replace(/^host=.*$/m, "host=elsewhere 0");
      writeFileSync(join(lock, "owner"), record);
    },
    "no owner": () => {},
  };
  for (const [label, make] of Object.entries(cases)) {
    const box = prepare(t, label.replace(" ", "-"));
    publishStub("v0.2.1");
    const lock = join(box.defaultDir, lockName);
    mkdirSync(lock, { recursive: true });
    make(box, lock);
    const before = snapshot(box.defaultDir);
    const result = await installWith(box);
    failed(result, /was left by an installer or uninstaller that cannot be identified/);
    assert.match(result.output, /If none is running, remove it with: rm -r /);
    failed(await uninstall(box), /cannot be identified/);
    assert.deepEqual(snapshot(box.defaultDir), before, `the ${label} lock is kept`);
    assert.equal(existsSync(box.binary()), false);
  }
});

test(
  "TC-08: a startup-file lock whose owner cannot be identified is reported and kept",
  unixOnly,
  async (t) => {
    const box = prepare(t);
    publishStub("v0.2.1");
    const rc = join(box.home, ".bashrc");
    writeFileSync(rc, "# my settings\n");
    const lock = join(box.home, ".agent-bridge-path.lock");
    mkdirSync(lock);
    writeFileSync(join(lock, "owner"), "not a lock record\n");
    const result = await installWith(box);
    ok(result);
    assert.match(
      result.output,
      /\.agent-bridge-path\.lock was left by an installer or uninstaller that cannot be identified, so the shell startup files were not changed/,
    );
    assert.match(result.output, /If none is running, remove it with: rm -r /);
    assert.equal(readFileSync(rc, "utf8"), "# my settings\n");
    const removed = await uninstall(box);
    ok(removed);
    assert.match(removed.output, /cannot be identified, so the shell startup files were not changed/);
    assert.equal(readFileSync(join(lock, "owner"), "utf8"), "not a lock record\n");
  },
);

test("TC-08: a lock held by an installer of v0.2.1 is respected", posixHost, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const lock = join(box.defaultDir, lockName);
  mkdirSync(lock, { recursive: true });
  const other = await holdLock(box, join(box.root, "other.lock"));
  box.defer(() => other.release());
  writeFileSync(join(lock, "pid"), `${other.pid}\n`);
  failed(await installWith(box), busy);
  assert.deepEqual(readFileSync(join(lock, "pid"), "utf8"), `${other.pid}\n`);
});

test("TC-09: Agent Bridge started while an update is prepared stops the update", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  const old = readFileSync(box.binary());
  publishStub("v0.2.1");
  const running = join(box.root, "running");
  const gate = stagedCheck(box, "0.2.1");
  const update = installWith(box, { env: { STUB_RUNNING: running } });
  await gate.reached();
  writeFileSync(running, "0.2.0");
  gate.release();
  const result = await update;
  failed(result, /Agent Bridge is currently running/);
  assert.doesNotMatch(result.output, /updated from/);
  assert.deepEqual(readFileSync(box.binary()), old);
  assertClean(box);
});

test("TC-09: Agent Bridge started after the last check is reported, not stopped", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  publishStub("v0.2.1");
  const running = join(box.root, "running");
  const gate = replacedCheck(box, "0.2.1");
  const update = installWith(box, { env: { STUB_RUNNING: running } });
  await gate.reached();
  writeFileSync(running, "0.2.0");
  gate.release();
  const result = await update;
  ok(result);
  assert.match(result.output, /updated from 0\.2\.0 to 0\.2\.1/);
  assert.match(result.output, /was started while it was being updated, and still runs 0\.2\.0/);
  assert.doesNotMatch(result.output, /stopped|killed/i);
  assert.equal(readFileSync(running, "utf8"), "0.2.0", "the running instance was left alone");
  assertClean(box);
});

test(
  "TC-09: a previous binary still running after the update is kept until the next run",
  windowsOnly,
  async (t) => {
    const box = prepare(t);
    await installed(box, "v0.2.0");
    publishStub("v0.2.1");
    const gate = replacedCheck(box, "0.2.1");
    const update = installWith(box);
    await gate.reached();
    const backup = join(box.defaultDir, findFile(box.defaultDir, names.backup));
    const hold = arm(box, "version", "0.2.0", match("path", backup));
    const previous = run(backup, ["--version"], { env: binaryEnv(box) });
    await hold.reached();
    gate.release();
    const result = await update;
    ok(result);
    assert.match(result.output, /updated from 0\.2\.0 to 0\.2\.1/);
    assert.match(result.output, /agent-bridge\.exe\.old\.[0-9a-f]+ could not be removed and was kept/);
    assert.ok(existsSync(backup), "the backup that still runs is kept");
    assert.ok(existsSync(join(box.defaultDir, journalName)), "the journal still names the backup");
    hold.release();
    await previous;
    ok(await installWith(box));
    assertClean(box);
  },
);

test("TC-10: an uninstallation cannot remove the files a recovery needs", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  const old = readFileSync(box.binary());
  const legacy = join(box.defaultDir, powershell ? "agent-bridge.exe.old" : ".agent-bridge.old");
  renameSync(box.binary(), legacy);
  publishStub("v0.2.1");
  const gate = arm(box, "version", "0.2.0", match("path", legacy));
  const recovering = installWith(box);
  await gate.reached();
  failed(await uninstall(box), busy);
  assert.deepEqual(readFileSync(legacy), old, "the only copy of the previous version is untouched");
  gate.release();
  const result = await recovering;
  ok(result);
  assert.match(result.output, /Restored Agent Bridge 0\.2\.0, left by an interrupted installation/);
  assert.match(result.output, /updated from 0\.2\.0 to 0\.2\.1/);
  assertClean(box);
});

test("TC-10: an installation during a recovery is refused, and the recovery finishes", async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  const old = readFileSync(box.binary());
  const legacy = join(box.defaultDir, powershell ? "agent-bridge.exe.old" : ".agent-bridge.old");
  renameSync(box.binary(), legacy);
  publishStub("v0.2.1");
  const gate = arm(box, "version", "0.2.0", match("path", legacy));
  const recovering = uninstall(box);
  await gate.reached();
  failed(await installWith(box), busy);
  assert.deepEqual(readFileSync(legacy), old);
  assert.equal(existsSync(box.binary()), false, "the installer did not install while the recovery ran");
  gate.release();
  const result = await recovering;
  ok(result);
  assert.match(result.output, /Restored Agent Bridge 0\.2\.0, left by an interrupted installation/);
  assert.match(result.output, /Agent Bridge 0\.2\.0 was uninstalled/);
  ok(await installWith(box));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assertClean(box);
});

test("TC-10: a recovery and an uninstallation run one after the other", posixHost, async (t) => {
  const box = prepare(t);
  await installed(box, "v0.2.0");
  const old = readFileSync(box.binary());
  publishStub("v0.2.1");
  const gate = replacedCheck(box, "0.2.1");
  let child;
  const killed = installWith(box, { group: true, onSpawn: (spawned) => (child = spawned) });
  await gate.reached();
  process.kill(-child.pid, "SIGKILL");
  await killed;
  const abandoned = readdirSync(box.tmp).filter((name) => name.startsWith("agent-bridge-install"));
  assert.equal(abandoned.length, 1, "the killed installation could not remove its temporary directory");
  assert.ok(existsSync(join(box.defaultDir, journalName)), "the killed installation left its journal");
  const backup = findFile(box.defaultDir, names.backup);
  assert.deepEqual(readFileSync(join(box.defaultDir, backup)), old);
  const restored = arm(box, "version", "0.2.0", match("path", box.binary()));
  const removing = uninstall(box);
  await restored.reached();
  failed(await installWith(box), busy);
  restored.release();
  const result = await removing;
  ok(result);
  assert.match(result.output, /Restored Agent Bridge 0\.2\.0/);
  assert.match(result.output, /Agent Bridge 0\.2\.0 was uninstalled/);
  assert.equal(existsSync(box.binary()), false);
  rmSync(join(box.tmp, abandoned[0]), { recursive: true });
  assertClean(box);
});

test("stub barriers pause the binary they were armed for", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  const gate = stagedCheck(box, "0.2.1");
  const pending = installWith(box);
  const reached = await gate.reached();
  assert.match(reached, powershell ? /agent-bridge\.exe\.new\./ : /\.agent-bridge\.new\./);
  gate.release();
  ok(await pending);
  assert.equal(sha256(readFileSync(box.binary())), sha256(stub("0.2.1")));
});
