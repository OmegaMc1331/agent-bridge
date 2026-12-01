import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { archiveName, consoleHost, ctrlC, windows } from "./fixtures.mjs";
import { arm, install, kind, match, msys, powershell, uninstall } from "./harness.mjs";
import {
  assertClean,
  files,
  findFile,
  journalName,
  leftovers,
  lockName,
  names,
  ok,
  prepare,
  publishStub,
  seedData,
  server,
  stubCache,
  target,
  versionOf,
} from "./suite.mjs";

const pwshMissing = (() => {
  if (kind !== "pwsh") {
    return false;
  }
  try {
    execFileSync("pwsh", ["-NoProfile", "-Command", "exit 0"], { stdio: "pipe" });
    return false;
  } catch {
    return true;
  }
})();
const supported = msys
  ? { skip: "POSIX signals cannot be sent to Git Bash processes" }
  : pwshMissing
    ? { skip: "pwsh is not installed" }
    : {};

const catchable = powershell ? ["Ctrl+C"] : ["SIGINT", "SIGTERM", "SIGHUP"];
const forced = powershell ? "forced termination" : "SIGKILL";
const exitCodes = { "Ctrl+C": 130, SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

function heldUntilExit(how, point) {
  return how === "SIGINT" || (how === "Ctrl+C" && point === "server");
}

function interrupt(child, how) {
  if (how === "Ctrl+C") {
    ctrlC(stubCache, child.pid);
  } else if (how === "forced termination") {
    execFileSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "pipe" });
  } else if (how === "SIGINT" || how === "SIGKILL") {
    process.kill(-child.pid, how);
  } else {
    process.kill(child.pid, how);
  }
}

function serverPoint(kindName, name) {
  return () => {
    const gate = server.gate(kindName, name);
    return { reached: gate.reached, release: gate.open, held: "server" };
  };
}

function binaryPoint(point, version, where) {
  return (box) => {
    const gate = arm(box, point, version, where ? match(where.kind, where.path(box)) : "");
    return { reached: gate.reached(), release: gate.release, held: "binary" };
  };
}

const phases = {
  "reading the release": { start: serverPoint("api"), changed: false },
  "downloading the archive": { start: serverPoint("asset", archiveName("v0.2.1", target)), changed: false },
  "downloading the checksums": { start: serverPoint("asset", "SHA256SUMS"), changed: false },
  "checking the verified binary": { start: binaryPoint("version", "0.2.1"), changed: false },
  "staging the new binary": {
    start: binaryPoint("version", "0.2.1", { kind: "dir", path: (box) => box.defaultDir }),
    changed: "staged",
  },
  "the last running check before the replacement": {
    start: (box) => {
      const staged = arm(box, "version", "0.2.1", match("dir", box.defaultDir));
      let check;
      const reached = staged.reached().then(() => {
        check = arm(box, "status", "0.2.0");
        staged.release();
        return check.reached();
      });
      return { reached, release: () => (check ?? staged).release(), held: "binary" };
    },
    changed: "staged",
  },
  "validating the replaced binary": {
    start: binaryPoint("version", "0.2.1", { kind: "path", path: (box) => box.binary() }),
    changed: "replaced",
  },
};

async function begin(t, label) {
  const box = prepare(t, label);
  publishStub("v0.2.0");
  ok(await install(box, server, { noModifyPath: true }));
  publishStub("v0.2.1");
  const data = seedData(box);
  return { box, data, old: readFileSync(box.binary()) };
}

function launch(box, operation = install) {
  let child;
  const args = operation === install ? [box, server, {}] : [box, {}];
  const options = args[args.length - 1];
  if (operation === install) {
    options.noModifyPath = true;
  }
  options.group = !windows;
  options.onSpawn = (spawned) => (child = spawned);
  if (powershell) {
    options.wrap = consoleHost(stubCache);
  }
  const result = operation(...args);
  return { result, child: () => child };
}

function assertUntouched(box, old, data) {
  assert.deepEqual(readFileSync(box.binary()), old, "the previous binary is intact");
  assert.deepEqual(files(box.data), data, "user data is intact");
}

async function finishes(box, data, restoredExpected) {
  const again = await install(box, server, { noModifyPath: true });
  ok(again);
  if (restoredExpected) {
    assert.match(again.output, /Restored Agent Bridge 0\.2\.0, left by an interrupted installation/);
  }
  assert.match(again.output, /updated from 0\.2\.0 to 0\.2\.1/);
  assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
  assert.deepEqual(files(box.data), data);
  assert.deepEqual(leftovers(box.defaultDir), []);
}

for (const [phase, { start, changed }] of Object.entries(phases)) {
  for (const how of catchable) {
    test(`${how} while ${phase} leaves the previous installation as it was`, supported, async (t) => {
      const { box, data, old } = await begin(t, "catchable");
      const point = start(box);
      const run = launch(box);
      await point.reached;
      interrupt(run.child(), how);
      if (!heldUntilExit(how, point.held)) {
        point.release();
      }
      const result = await run.result;
      point.release();
      assert.equal(result.code, exitCodes[how], result.output);
      assert.doesNotMatch(result.output, /error:/);
      assert.doesNotMatch(result.output, /updated from|installed successfully/);
      assertUntouched(box, old, data);
      assertClean(box);
      await finishes(box, data, false);
    });
  }

  test(`${forced} while ${phase} leaves a state the next run recovers`, supported, async (t) => {
    const { box, data, old } = await begin(t, "forced");
    const point = start(box);
    const run = launch(box);
    await point.reached;
    interrupt(run.child(), forced);
    await run.result;
    point.release();
    const dir = box.defaultDir;
    assert.deepEqual(files(box.data), data, "user data is intact");
    if (changed === "replaced") {
      assert.equal(versionOf(box.binary()), "agent-bridge 0.2.1");
      assert.deepEqual(
        readFileSync(join(dir, findFile(dir, names.backup))),
        old,
        "the backup holds the previous binary",
      );
    } else {
      assert.deepEqual(readFileSync(box.binary()), old, "the previous binary is intact");
    }
    assert.equal(
      existsSync(join(dir, journalName)),
      changed !== false,
      "a journal exists once files were changed",
    );
    if (changed) {
      assert.ok(findFile(dir, names.staged) || changed === "replaced", "the staged binary is still there");
    }
    if (powershell) {
      assert.equal(existsSync(join(dir, lockName)), false, "Windows released the lock with the process");
    }
    await finishes(box, data, changed === "replaced");
    assert.equal(existsSync(join(dir, lockName)), false);
  });
}

test(`${catchable[0]} while the uninstaller checks the binary leaves it installed`, supported, async (t) => {
  const { box, data, old } = await begin(t, "uninstall");
  const point = arm(box, "status", "0.2.0", match("path", box.binary()));
  const run = launch(box, uninstall);
  await point.reached();
  interrupt(run.child(), catchable[0]);
  if (!heldUntilExit(catchable[0], "binary")) {
    point.release();
  }
  const result = await run.result;
  point.release();
  assert.equal(result.code, exitCodes[catchable[0]], result.output);
  assert.doesNotMatch(result.output, /error:/);
  assertUntouched(box, old, data);
  assertClean(box);
  ok(await uninstall(box));
  assert.equal(existsSync(box.binary()), false);
  assert.deepEqual(files(box.data), data);
});

test(
  `${forced} of the uninstaller never leaves a lock behind that blocks the next run`,
  supported,
  async (t) => {
    const { box, data } = await begin(t, "uninstall-forced");
    const point = arm(box, "version", "0.2.0", match("path", box.binary()));
    const run = launch(box, uninstall);
    await point.reached();
    interrupt(run.child(), forced);
    await run.result;
    point.release();
    const removed = await uninstall(box);
    ok(removed);
    assert.match(removed.output, /Agent Bridge 0\.2\.0 was uninstalled/);
    assert.deepEqual(files(box.data), data);
    assert.equal(existsSync(box.binary()), false);
    assert.deepEqual(leftovers(box.defaultDir), []);
  },
);
