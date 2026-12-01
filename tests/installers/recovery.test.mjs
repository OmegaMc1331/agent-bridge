import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sha256, windows } from "./fixtures.mjs";
import { arm, match, msys, powershell, shellPath } from "./harness.mjs";
import {
  assertClean,
  failed,
  files,
  findFile,
  holdFile,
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
  snapshot,
  stub,
  uninstallWith,
  unixOnly,
  userPath,
  versionOf,
  windowsOnly,
} from "./suite.mjs";

const fixed = powershell
  ? {
      staged: "agent-bridge.exe.new.4b1d0e2f9a7c",
      backup: "agent-bridge.exe.old.4b1d0e2f9a7c",
      legacyOld: "agent-bridge.exe.old",
      legacyNew: "agent-bridge.exe.new",
      foreignOld: "agent-bridge.exe.old.0bad",
      foreignNew: "agent-bridge.exe.new.0bad",
    }
  : {
      staged: ".agent-bridge.new.4242",
      backup: ".agent-bridge.old.4242",
      legacyOld: ".agent-bridge.old",
      legacyNew: ".agent-bridge.new",
      foreignOld: ".agent-bridge.old.999",
      foreignNew: ".agent-bridge.new.999",
    };
const restored = /Restored Agent Bridge 0\.2\.0, left by an interrupted installation/;
const updated = /updated from 0\.2\.0 to 0\.2\.1/;
const notRecoverable = /was interrupted and cannot be finished automatically/;

function content(kind) {
  if (kind === "old") {
    return stub("0.2.0");
  }
  if (kind === "new") {
    return stub("0.2.1");
  }
  return kind;
}

function scene(box, { binary, staged, backup, journal }) {
  const dir = box.defaultDir;
  mkdirSync(dir, { recursive: true });
  const write = (name, kind) => {
    if (kind) {
      writeFileSync(join(dir, name), content(kind), { mode: 0o755 });
    }
  };
  write(powershell ? "agent-bridge.exe" : "agent-bridge", binary);
  write(fixed.staged, staged ? "new" : null);
  write(fixed.backup, backup);
  if (journal) {
    const previous = journal.previous ?? "0.2.0";
    const fields = {
      "agent-bridge-install-journal": journal.version ?? "1",
      phase: journal.phase ?? "prepared",
      previous,
      previous_sha256: previous === "none" ? "" : sha256(content("old")),
      target: "0.2.1",
      target_sha256: sha256(content("new")),
      staged: journal.staged ?? fixed.staged,
      backup: previous === "none" ? "" : fixed.backup,
    };
    const text =
      journal.text ??
      Object.entries(fields)
        .map(([key, value]) => `${key}=${value}\n`)
        .join("");
    writeFileSync(join(dir, journalName), text);
  }
}

function releases() {
  publishStub("v0.2.0");
  publishStub("v0.2.1");
}

async function recovers(t, label, layout, expect) {
  const box = prepare(t, label);
  releases();
  const data = seedData(box);
  scene(box, layout);
  const result = await installWith(box);
  ok(result);
  if (expect.restored) {
    assert.match(result.output, restored);
  } else {
    assert.doesNotMatch(result.output, restored);
  }
  assert.match(result.output, expect.outcome);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assert.deepEqual(readFileSync(box.binary()), content("new"));
  assert.deepEqual(files(box.data), data);
  assertClean(box);
}

test("R05: an update interrupted after the new binary was staged is undone, then done again", async (t) => {
  await recovers(
    t,
    "staged",
    { binary: "old", staged: true, backup: powershell ? null : "old", journal: {} },
    {
      restored: false,
      outcome: updated,
    },
  );
});

test("R06: an update interrupted after the backup was made restores or keeps the previous binary", async (t) => {
  const layout = powershell
    ? { binary: null, staged: true, backup: "old", journal: {} }
    : { binary: "old", staged: true, backup: "old", journal: {} };
  await recovers(t, "backup", layout, { restored: powershell, outcome: updated });
});

test("R07: an update interrupted during the replacement restores the previous binary", async (t) => {
  const layout = powershell
    ? { binary: null, staged: true, backup: "old", journal: {} }
    : { binary: "new", staged: false, backup: "old", journal: {} };
  await recovers(t, "replacing", layout, { restored: true, outcome: updated });
});

test("R08: an update interrupted before the new binary was validated restores the previous one", async (t) => {
  await recovers(
    t,
    "replaced",
    { binary: "new", staged: false, backup: "old", journal: {} },
    {
      restored: true,
      outcome: updated,
    },
  );
});

test("R08: an update interrupted after it was committed keeps the new binary", async (t) => {
  await recovers(
    t,
    "committed",
    { binary: "new", backup: "old", journal: { phase: "committed" } },
    {
      restored: false,
      outcome: /Agent Bridge 0\.2\.1 is already installed/,
    },
  );
});

test("R08: a first installation interrupted before validation is removed, then done again", async (t) => {
  await recovers(
    t,
    "fresh",
    { binary: "new", journal: { previous: "none" } },
    {
      restored: false,
      outcome: /Agent Bridge 0\.2\.1 installed successfully/,
    },
  );
});

test("R11: a rollback interrupted after the previous binary was put back is finished", async (t) => {
  await recovers(
    t,
    "rollback",
    { binary: "old", staged: true, backup: null, journal: {} },
    {
      restored: false,
      outcome: updated,
    },
  );
});

test("R12: the uninstaller finishes an interrupted update before removing Agent Bridge", async (t) => {
  const box = prepare(t);
  const data = seedData(box);
  scene(box, { binary: "new", backup: "old", journal: {} });
  const result = await uninstallWith(box);
  ok(result);
  assert.match(result.output, restored);
  assert.match(result.output, /Agent Bridge 0\.2\.0 was uninstalled/);
  assert.equal(existsSync(box.binary()), false);
  assertClean(box);
  assert.deepEqual(files(box.data), data);
  const again = await uninstallWith(box);
  ok(again);
  assert.match(again.output, /not installed in/);
});

test("R13: files the installer did not create are never deleted", async (t) => {
  const box = prepare(t);
  releases();
  mkdirSync(box.defaultDir, { recursive: true });
  const foreign = {
    [fixed.foreignOld]: "someone else's file",
    [fixed.foreignNew]: "another file",
    [fixed.legacyNew]: "left by v0.2.1",
  };
  for (const [name, text] of Object.entries(foreign)) {
    writeFileSync(join(box.defaultDir, name), text);
  }
  ok(await installWith(box, { version: "v0.2.0" }));
  ok(await installWith(box));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  const removed = await uninstallWith(box);
  ok(removed);
  for (const [name, text] of Object.entries(foreign)) {
    assert.equal(readFileSync(join(box.defaultDir, name), "utf8"), text, `${name} is kept`);
    assert.match(
      removed.output,
      new RegExp(`${name.replace(/\./g, "\\.")} was left by an earlier installation and was kept`),
    );
  }
  assert.equal(existsSync(join(box.defaultDir, journalName)), false);
});

test("R13: an unfinished journal file is discarded", async (t) => {
  const box = prepare(t);
  releases();
  mkdirSync(box.defaultDir, { recursive: true });
  writeFileSync(join(box.defaultDir, `${journalName}.tmp`), "agent-bridge-install-jour");
  ok(await installWith(box));
  assertClean(box);
});

test("R14: a backup that is the only copy of the previous version is restored", async (t) => {
  const journaled = prepare(t, "journaled");
  releases();
  scene(journaled, { binary: null, backup: "old", journal: {} });
  const first = await installWith(journaled);
  ok(first);
  assert.match(first.output, restored);
  assertClean(journaled);

  const legacy = prepare(t, "legacy");
  releases();
  mkdirSync(legacy.defaultDir, { recursive: true });
  writeFileSync(join(legacy.defaultDir, fixed.legacyOld), content("old"), { mode: 0o755 });
  const second = await installWith(legacy);
  ok(second);
  assert.match(second.output, restored);
  assert.match(second.output, updated);
  assertClean(legacy);
});

test("R14: a backup is kept when the installed binary is damaged", async (t) => {
  const box = prepare(t);
  releases();
  mkdirSync(box.defaultDir, { recursive: true });
  writeFileSync(box.binary(), "damaged");
  writeFileSync(join(box.defaultDir, fixed.legacyOld), content("old"), { mode: 0o755 });
  const before = snapshot(box.defaultDir);
  failed(await installWith(box), /does not report an Agent Bridge version/);
  failed(await uninstallWith(box), /does not report an Agent Bridge version; not removing it/);
  assert.deepEqual(snapshot(box.defaultDir), before);
});

test("R14: a recovery that cannot tell which copy is right changes nothing", async (t) => {
  const layouts = {
    "foreign binary": { binary: "edited by hand", backup: "old", journal: {} },
    "damaged backup": { binary: null, backup: "truncated", journal: {} },
    "missing backup": { binary: "new", backup: null, journal: {} },
    "committed elsewhere": { binary: "old", backup: "old", journal: { phase: "committed" } },
  };
  for (const [label, layout] of Object.entries(layouts)) {
    const box = prepare(t, label.replace(" ", "-"));
    releases();
    scene(box, layout);
    const before = snapshot(box.defaultDir);
    const install = await installWith(box);
    failed(install, notRecoverable);
    assert.match(
      install.output,
      /Nothing was changed\. See https:\/\/github\.com\/OmegaMc1331\/agent-bridge\/blob\/main\/docs\/installer-transactions\.md#manual-recovery/,
    );
    failed(await uninstallWith(box), notRecoverable);
    const after = snapshot(box.defaultDir);
    delete after[lockName];
    assert.deepEqual(after, before, `the ${label} layout is left as it was`);
  }
});

test("R14: a damaged journal is reported and nothing is removed", async (t) => {
  const journals = {
    garbage: { text: "not a journal\n" },
    "future format": { version: "2" },
    "path outside": { staged: "../../outside" },
  };
  for (const [label, journal] of Object.entries(journals)) {
    const box = prepare(t, label.replace(" ", "-"));
    releases();
    scene(box, { binary: "new", backup: "old", journal });
    const before = snapshot(box.defaultDir);
    const result = await installWith(box);
    failed(result, /is damaged/);
    failed(await uninstallWith(box), /is damaged/);
    const after = snapshot(box.defaultDir);
    delete after[lockName];
    assert.deepEqual(after, before, `the ${label} journal and its files are kept`);
  }
});

test("R20: a recovery interrupted a second time is finished by the next run", async (t) => {
  const layouts = {
    "after putting the backup back": { binary: "old", staged: true, backup: null, journal: {} },
    "after removing the new binary": { binary: null, staged: true, backup: "old", journal: {} },
  };
  for (const [label, layout] of Object.entries(layouts)) {
    const box = prepare(t, label.replaceAll(" ", "-"));
    releases();
    const data = seedData(box);
    scene(box, layout);
    const result = await installWith(box);
    ok(result);
    assert.match(result.output, updated);
    assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
    assert.deepEqual(files(box.data), data);
    assertClean(box);
  }
});

test("R09: a binary that prints its version but fails is never installed", async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  ok(await installWith(box));
  const old = readFileSync(box.binary());
  publishStub("v0.2.1", { versionExit: 1 });
  failed(await installWith(box), /does not run on this system \(it reported 'agent-bridge 0\.2\.1'\)/);
  assert.deepEqual(readFileSync(box.binary()), old);
  assertClean(box);
});

async function failedRollback(t, block) {
  const box = prepare(t);
  publishStub("v0.2.0");
  ok(await installWith(box));
  const old = readFileSync(box.binary());
  publishStub("v0.2.1");
  const failAt = powershell ? box.binary() : shellPath(box.binary());
  const gate = arm(box, "version", "0.2.1", match("path", box.binary()));
  const update = installWith(box, { env: { STUB_FAIL_AT: failAt, STUB_FAIL_VERSION: "0.2.1" } });
  await gate.reached();
  const backup = findFile(box.defaultDir, names.backup);
  const unblock = await block(box, join(box.defaultDir, backup));
  gate.release();
  const result = await update;
  failed(
    result,
    /the installed agent-bridge(\.exe)? did not start, and the previous state could not be put back/,
  );
  assert.deepEqual(
    readFileSync(join(box.defaultDir, backup)),
    old,
    "the backup survives the failed rollback",
  );
  assert.ok(existsSync(join(box.defaultDir, journalName)), "the journal still describes the backup");
  await unblock();
  const again = await installWith(box);
  ok(again);
  assert.match(again.output, restored);
  assert.match(again.output, updated);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assertClean(box);
}

test("R10: a rollback that cannot restore the previous binary keeps its backup", posixHost, async (t) => {
  if (process.getuid?.() === 0) {
    t.skip("permissions are not enforced for root");
    return;
  }
  await failedRollback(t, async (box) => {
    chmodSync(box.defaultDir, 0o555);
    box.defer(() => chmodSync(box.defaultDir, 0o755));
    return () => chmodSync(box.defaultDir, 0o755);
  });
});

test("R10: a rollback blocked by another program keeps its backup on Windows", windowsOnly, async (t) => {
  await failedRollback(t, async (box, backup) => {
    const held = await holdFile(backup, "Read");
    box.defer(() => held.release());
    return () => held.release();
  });
});

test("R16: the uninstaller refuses a directory it cannot write to and keeps the binary", async (t) => {
  if (msys || (!windows && process.getuid?.() === 0)) {
    t.skip("permissions are not enforced here");
    return;
  }
  const box = prepare(t);
  publishStub("v0.2.1");
  ok(await installWith(box));
  const before = readFileSync(box.binary());
  let restore;
  if (windows) {
    const user = execFileSync("whoami", { encoding: "utf8" }).trim();
    execFileSync("icacls", [box.defaultDir, "/deny", `${user}:(OI)(CI)(W,D,DC)`], { stdio: "pipe" });
    restore = () => execFileSync("icacls", [box.defaultDir, "/remove:d", user], { stdio: "pipe" });
  } else {
    chmodSync(box.defaultDir, 0o555);
    restore = () => chmodSync(box.defaultDir, 0o755);
  }
  box.defer(restore);
  failed(await uninstallWith(box), /is not writable/);
  restore();
  assert.deepEqual(readFileSync(box.binary()), before);
});

test("R17: a full disk leaves the previous binary in place", unixOnly, async (t) => {
  const small = process.env.INSTALLER_SMALL_FS;
  if (!small) {
    t.skip("set INSTALLER_SMALL_FS to a directory on a small file system");
    return;
  }
  const box = prepare(t);
  const dir = join(small, `ab-${process.pid}-${Date.now()}`);
  mkdirSync(dir);
  box.defer(() => execFileSync("rm", ["-rf", dir]));
  publishStub("v0.2.0");
  ok(await installWith(box, { installDir: dir }));
  const old = readFileSync(box.binary(dir));
  publishStub("v0.2.1", { padding: 4 * 1024 * 1024 });
  failed(
    await installWith(box, { installDir: dir }),
    /could not write the new agent-bridge to .*; nothing was changed/,
  );
  assert.deepEqual(readFileSync(box.binary(dir)), old);
  assertClean(box, dir);
});

test("R18: a binary held open by another program is not replaced or removed", windowsOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.0");
  ok(await installWith(box));
  const old = readFileSync(box.binary());
  publishStub("v0.2.1");
  const held = await holdFile(box.binary(), "Read");
  box.defer(() => held.release());
  failed(await installWith(box), /is in use by another program/);
  failed(await uninstallWith(box), /is in use by another program/);
  assert.deepEqual(readFileSync(box.binary()), old);
  assertClean(box);
  await held.release();
  ok(await installWith(box));
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
});

test("R19: a startup file that cannot be changed does not undo the installation", unixOnly, async (t) => {
  const box = prepare(t);
  publishStub("v0.2.1");
  mkdirSync(join(box.home, ".bashrc"));
  const result = await installWith(box);
  ok(result);
  assert.match(result.output, /Could not write to ~\/\.bashrc; add this line to it yourself/);
  assert.match(result.output, /Agent Bridge 0\.2\.1 installed successfully/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assertClean(box);
});

test(
  "R19: a user PATH that cannot be changed does not undo the installation",
  { ...windowsOnly, ...(userPath ? {} : { skip: "set INSTALLER_TEST_USER_PATH=1 to change the user PATH" }) },
  async (t) => {
    const box = prepare(t);
    publishStub("v0.2.1");
    const before = readUserPath();
    const mutex = await holdPathMutex();
    box.defer(() => mutex.release());
    const result = await installWith(box, { noModifyPath: false });
    await mutex.release();
    ok(result);
    assert.match(result.output, /kept the user PATH busy; it was not changed/);
    assert.match(result.output, /Agent Bridge 0\.2\.1 installed successfully/);
    assert.match(result.output, /is not on your PATH/);
    assert.deepEqual(readUserPath(), before);
    assertClean(box);
  },
);
