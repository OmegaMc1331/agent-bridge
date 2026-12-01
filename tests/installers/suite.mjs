import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, afterEach } from "node:test";
import {
  archiveName,
  checksums,
  hostTarget,
  loadReleaseDir,
  packEntries,
  release,
  sha256,
  stubBinary,
} from "./fixtures.mjs";
import {
  baseEnv,
  install,
  installedVersion,
  makeSandbox,
  msys,
  powershell,
  shell,
  shellFunctions,
  shellPath,
  simulatePlatform,
  uninstall,
} from "./harness.mjs";
import { startServer } from "./server.mjs";

export const server = await startServer();
export const stubCache = join(tmpdir(), `ab-installer-stubs-${process.pid}`);
after(async () => {
  await server.close();
  rmSync(stubCache, { recursive: true, force: true });
});

export const target = msys ? "x86_64-unknown-linux-gnu" : hostTarget();
export const candidate = msys ? null : loadReleaseDir(process.env.INSTALLER_CANDIDATE_DIR);
export const previous = msys ? null : loadReleaseDir(process.env.INSTALLER_PREVIOUS_DIR);
export const older = msys ? null : loadReleaseDir(process.env.INSTALLER_OLDER_DIR);
const realReleases =
  candidate &&
  previous &&
  candidate.assets[archiveName(candidate.tag, target)] &&
  previous.assets[archiveName(previous.tag, target)];
export const needsReal = realReleases
  ? {}
  : { skip: "INSTALLER_CANDIDATE_DIR and INSTALLER_PREVIOUS_DIR are not set" };
export const needsOlder =
  realReleases && older?.assets[archiveName(older.tag, target)]
    ? {}
    : { skip: "INSTALLER_OLDER_DIR is not set" };
export const unixOnly = powershell ? { skip: "install.sh only" } : {};
export const posixHost = powershell || msys ? { skip: "needs a Linux or macOS host" } : {};
export const windowsOnly = powershell ? {} : { skip: "install.ps1 only" };
export const userPath = powershell && process.env.INSTALLER_TEST_USER_PATH === "1";

export const names = powershell
  ? {
      binary: "agent-bridge.exe",
      staged: /^agent-bridge\.exe\.new\.[0-9a-f]+$/,
      backup: /^agent-bridge\.exe\.old\.[0-9a-f]+$/,
    }
  : {
      binary: "agent-bridge",
      staged: /^\.agent-bridge\.new\.[0-9]+$/,
      backup: /^\.agent-bridge\.old\.[0-9]+$/,
    };
export const lockName = ".agent-bridge-install.lock";
export const journalName = ".agent-bridge-install.journal";

export function prepare(t, label) {
  server.reset();
  const box = makeSandbox(t, label);
  if (msys) {
    simulatePlatform(box, { system: "Linux", machine: "x86_64" });
  }
  return box;
}

export function stub(version, options) {
  return stubBinary(stubCache, version, options);
}

export function publishStub(tag, options = {}) {
  const binary = stub(tag.slice(1), {
    broken: options.broken,
    versionExit: options.versionExit,
    padding: options.padding,
  });
  server.publish(tag, release(tag, options.target ?? target, binary), {
    prerelease: options.prerelease,
    draft: options.draft,
  });
  return binary;
}

export function publishEntries(tag, entries, { sums } = {}) {
  const name = archiveName(tag, target);
  const archive = packEntries(target, entries);
  server.publish(tag, { [name]: archive, SHA256SUMS: sums ?? checksums({ [name]: archive }) });
  return name;
}

export function installWith(box, options = {}) {
  const settled = { ...options };
  if (powershell && settled.noModifyPath === undefined) {
    settled.noModifyPath = true;
  }
  return install(box, server, settled);
}

export function uninstallWith(box, options = {}) {
  return uninstall(box, options);
}

export function ok(result) {
  assert.equal(result.code, 0, result.output);
}

export function failed(result, pattern, code = 1) {
  assert.equal(result.code, code, result.output);
  assert.match(result.output, pattern);
}

export function versionOf(path) {
  return installedVersion(path);
}

export function leftovers(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir).filter((name) =>
    /^\.?agent-bridge(\.exe)?\.(new|old)(\.[0-9a-f]+)?$|^\.agent-bridge-install\.(lock|journal)/.test(name),
  );
}

export function assertClean(box, dir = box.defaultDir) {
  assert.deepEqual(leftovers(dir), [], "no temporary files are left in the install directory");
  const temporary = readdirSync(box.tmp).filter((name) => name.startsWith("agent-bridge-install"));
  assert.deepEqual(temporary, [], "the temporary download directory is removed");
  const home = readdirSync(box.home).filter((name) => name.startsWith(".agent-bridge-path"));
  assert.deepEqual(home, [], "the PATH lock and temporary startup files are removed");
}

export function assertNothingInstalled(box, dir = box.defaultDir) {
  assert.equal(existsSync(box.binary(dir)), false, "no binary was installed");
  assertClean(box, dir);
}

export function files(dir) {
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

export function seedData(box) {
  mkdirSync(join(box.data, "logs"), { recursive: true });
  writeFileSync(join(box.data, "agent-bridge.db"), "projects, sessions and layouts");
  writeFileSync(join(box.data, "agent-bridge.db.schema-1.1764547200000.backup"), "backup");
  writeFileSync(join(box.data, "logs", "agent-bridge.log"), "log line");
  return files(box.data);
}

export function installBinary(box, version, dir = box.defaultDir) {
  mkdirSync(dir, { recursive: true });
  const data = stub(version);
  writeFileSync(box.binary(dir), data, { mode: 0o755 });
  return data;
}

export function snapshot(dir) {
  const result = {};
  if (!existsSync(dir)) {
    return result;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      result[entry.name] = "link";
    } else if (entry.isDirectory()) {
      const owner = join(path, "owner");
      result[entry.name] = existsSync(owner) ? `dir:${sha256(readFileSync(owner))}` : "dir";
    } else if (entry.name === lockName) {
      result[entry.name] = "lock";
    } else {
      result[entry.name] = sha256(readFileSync(path));
    }
  }
  return result;
}

export function findFile(dir, pattern) {
  return readdirSync(dir).find((name) => pattern.test(name));
}

export function watch(child) {
  let text = "";
  const waiters = [];
  const feed = (chunk) => {
    text += chunk;
    for (const waiter of waiters.splice(0)) {
      if (waiter.pattern.test(text)) {
        waiter.resolve();
      } else {
        waiters.push(waiter);
      }
    }
  };
  child.stdout.on("data", feed);
  child.stderr.on("data", feed);
  return {
    until(pattern) {
      if (pattern.test(text)) {
        return Promise.resolve();
      }
      return new Promise((resolve) => waiters.push({ pattern, resolve }));
    },
  };
}

export function started(operation, options = {}) {
  let watcher;
  const result = operation({
    ...options,
    onSpawn: (child) => {
      watcher = watch(child);
      options.onSpawn?.(child);
    },
  });
  return { result, until: (pattern) => watcher.until(pattern) };
}

export function holder(exe, args, env = process.env) {
  const child = spawn(exe, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let output = "";
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("ready")) {
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => reject(new Error(`the holder stopped with ${code}: ${output}`)));
  });
  const closed = new Promise((resolve) => child.on("close", resolve));
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      child.stdin.end("\n");
    }
    return closed;
  };
  holders.add(release);
  return ready.then(
    () => ({ pid: child.pid, release }),
    (error) => {
      child.kill();
      throw error;
    },
  );
}

const holders = new Set();
afterEach(async () => {
  for (const release of holders) {
    await release();
  }
  holders.clear();
});

const lockFunctions = [
  "detail",
  "machine_name",
  "boot_id",
  "process_start",
  "owner_record",
  "record_value",
  "owner_state",
  "create_lock",
  "break_lock",
  "take_lock",
  "drop_lock",
];

export function lockScript(body) {
  return ["verbose=0", "nl='\n'", ...shellFunctions("install.sh", lockFunctions), body].join("\n");
}

export function holdLock(box, path) {
  if (powershell) {
    const script =
      "$f = New-Object IO.FileStream -ArgumentList $env:AB_LOCK, 'OpenOrCreate', 'ReadWrite', 'None', 1, 'DeleteOnClose'; [Console]::Out.WriteLine('ready'); [Console]::In.ReadLine() | Out-Null; $f.Dispose()";
    return holder("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      ...process.env,
      AB_LOCK: path,
    });
  }
  const script = lockScript('take_lock "$1" || exit 1\necho ready\nread -r line\ndrop_lock "$1"');
  return holder(shell[0], [...shell.slice(1), "-c", script, "holder", shellPath(path)], baseEnv(box));
}

export function deadOwner(box, path) {
  mkdirSync(path, { recursive: true });
  const script = lockScript('owner_record >"$1/owner"');
  execFileSync(shell[0], [...shell.slice(1), "-c", script, "owner", shellPath(path)], { env: baseEnv(box) });
}

export function holdPathMutex() {
  const script =
    "$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $m = New-Object Threading.Mutex -ArgumentList $false, \"Global\\AgentBridgeInstaller-Path-$sid\"; [void]$m.WaitOne(); [Console]::Out.WriteLine('ready'); [Console]::In.ReadLine() | Out-Null; $m.ReleaseMutex(); $m.Dispose()";
  return holder("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
}

export function holdFile(path, share = "Read") {
  const script =
    "$f = [IO.File]::Open($env:AB_FILE, 'Open', 'Read', $env:AB_SHARE); [Console]::Out.WriteLine('ready'); [Console]::In.ReadLine() | Out-Null; $f.Dispose()";
  return holder("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    ...process.env,
    AB_FILE: path,
    AB_SHARE: share,
  });
}

export function readUserPath() {
  const script =
    "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); if ($k.GetValueNames() -contains 'Path') { $v = $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $kind = [string]$k.GetValueKind('Path') } else { $v = $null; $kind = 'None' }; ConvertTo-Json -Compress @{ value = $v; kind = $kind }";
  return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }));
}

export function writeUserPath({ value, kind }) {
  const script =
    "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); if ($env:AB_KIND -eq 'None') { $k.DeleteValue('Path', $false) } else { $k.SetValue('Path', $env:AB_VALUE, $env:AB_KIND) }; $k.Close()";
  execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    env: { ...process.env, AB_VALUE: value ?? "", AB_KIND: kind },
  });
}

export function readReceipt() {
  const script =
    "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\AgentBridge\\Installer'); if ($k) { ConvertTo-Json -Compress @($k.GetValue('PathEntries')) } else { 'null' }";
  return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }));
}
