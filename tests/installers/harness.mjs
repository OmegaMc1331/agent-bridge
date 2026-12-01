import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { windows } from "./fixtures.mjs";

export const root = fileURLToPath(new URL("../..", import.meta.url));
export const kind = process.env.INSTALLER ?? (windows ? "powershell" : "sh");
export const powershell = kind === "powershell" || kind === "pwsh";
export const shell = (process.env.INSTALLER_SHELL ?? "sh").split(" ").filter(Boolean);
const scriptDir = process.env.INSTALLER_SCRIPT_DIR || root;
const scripts = {
  install: join(scriptDir, powershell ? "install.ps1" : "install.sh"),
  uninstall: join(scriptDir, powershell ? "uninstall.ps1" : "uninstall.sh"),
};

export const msys = windows && !powershell;

export function shellPath(path) {
  if (!msys) {
    return path;
  }
  return execFileSync("cygpath", ["-u", path], { encoding: "utf8" }).trim();
}

export function executableName() {
  return powershell ? "agent-bridge.exe" : "agent-bridge";
}

export function makeSandbox(t, label = "sandbox") {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "ab-installer-")));
  const top = join(base, label);
  const box = {
    root: top,
    home: join(top, "home"),
    data: join(top, "data"),
    localAppData: join(top, "localappdata"),
    tmp: join(top, "tmp"),
    stubs: join(top, "stubs"),
    barriers: join(top, "barriers"),
  };
  for (const dir of [box.home, box.tmp, box.stubs, box.localAppData, box.barriers]) {
    mkdirSync(dir, { recursive: true });
  }
  box.defaultDir = powershell ? join(box.localAppData, "AgentBridge", "bin") : join(box.home, ".local", "bin");
  box.binary = (dir = box.defaultDir) => join(dir, executableName());
  const deferred = [() => releaseAll(box)];
  box.defer = (cleanup) => deferred.push(cleanup);
  t.after(async () => {
    for (const cleanup of deferred.reverse()) {
      await Promise.resolve()
        .then(cleanup)
        .catch(() => {});
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        rmSync(base, { recursive: true, force: true });
        return;
      } catch {
        execFileSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"]);
      }
    }
  });
  return box;
}

export function simulatePlatform(box, platform) {
  const tools = {
    uname: `#!/bin/sh
case "$1" in
-s) echo "${platform.system}" ;;
-m) echo "${platform.machine}" ;;
*) echo "${platform.system}" ;;
esac
`,
    sysctl: `#!/bin/sh
case "$2" in
sysctl.proc_translated) ${platform.translated === undefined ? "exit 1" : `echo ${platform.translated}`} ;;
hw.optional.arm64) ${platform.arm64 === undefined ? "exit 1" : `echo ${platform.arm64}`} ;;
*) exit 1 ;;
esac
`,
    sw_vers: `#!/bin/sh
echo "${platform.macos ?? "14.5"}"
`,
    getconf: `#!/bin/sh
case "$1" in
LONG_BIT) echo "${platform.longBit ?? 64}" ;;
GNU_LIBC_VERSION) ${platform.glibc === null ? "exit 1" : `echo "glibc ${platform.glibc ?? "2.39"}"`} ;;
*) exit 1 ;;
esac
`,
    ldd: `#!/bin/sh
${platform.musl ? 'echo "musl libc (x86_64)" >&2' : 'echo "ldd (GNU libc) 2.39"'}
`,
  };
  for (const [name, body] of Object.entries(tools)) {
    const path = join(box.stubs, name);
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  }
  box.simulated = true;
}

export function baseEnv(box, server, extra) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^AGENT_BRIDGE_/i.test(name) || /^STUB_/i.test(name)) {
      delete env[name];
    }
  }
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const systemPath = env[pathKey];
  delete env[pathKey];
  env.PATH = box.simulated ? `${box.stubs}${delimiter}${systemPath}` : systemPath;
  if (powershell) {
    env.LOCALAPPDATA = box.localAppData;
    env.AGENT_BRIDGE_HOME = box.data;
    env.TEMP = box.tmp;
    env.TMP = box.tmp;
  } else {
    env.HOME = shellPath(box.home);
    env.TMPDIR = shellPath(box.tmp);
    env.SHELL = "/bin/bash";
    env.AGENT_BRIDGE_HOME = shellPath(box.data);
    delete env.XDG_CONFIG_HOME;
    delete env.ZDOTDIR;
  }
  env.STUB_BARRIER = shellPath(box.barriers);
  if (server) {
    env.AGENT_BRIDGE_INSTALL_TEST_SERVER = server.url;
  }
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (name === "PATH") {
      env.PATH = box.simulated ? `${box.stubs}${delimiter}${value}` : value;
    } else if (value === undefined || value === null) {
      delete env[name];
    } else {
      env[name] = value;
    }
  }
  return env;
}

function optionArgs(options) {
  const args = [];
  const add = (flag, ps, value) => {
    if (value === undefined || value === false) {
      return;
    }
    if (powershell) {
      args.push(ps);
    } else {
      args.push(flag);
    }
    if (value !== true) {
      args.push(powershell ? value : shellPath(value));
    }
  };
  add("--version", "-Version", options.version);
  add("--install-dir", "-InstallDir", options.installDir);
  add("--no-modify-path", "-NoModifyPath", options.noModifyPath);
  add("--allow-downgrade", "-AllowDowngrade", options.allowDowngrade);
  add("--non-interactive", "-NonInteractive", options.nonInteractive);
  add("--verbose", "-Verbose", options.verbose);
  add("--help", "-Help", options.help);
  return [...args, ...(options.raw ?? [])];
}

function quotePs(value) {
  return `'${value.replace(/'/g, "''")}'`;
}

function command(script, args, mode, prelude = "") {
  if (powershell) {
    const exe = kind === "pwsh" ? "pwsh" : "powershell.exe";
    const common = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
    if (mode === "iex") {
      return {
        exe,
        args: [...common, "-Command", `iex ([IO.File]::ReadAllText(${quotePs(script)})); exit $LASTEXITCODE`],
      };
    }
    if (mode === "scriptblock") {
      const rest = args.map((arg) => (arg.startsWith("-") ? arg : quotePs(arg))).join(" ");
      return {
        exe,
        args: [
          ...common,
          "-Command",
          `${prelude}; & ([scriptblock]::Create([IO.File]::ReadAllText(${quotePs(script)}))) ${rest}; exit $LASTEXITCODE`,
        ],
      };
    }
    return { exe, args: [...common, "-File", script, ...args] };
  }
  if (mode === "file") {
    return { exe: shell[0], args: [...shell.slice(1), shellPath(script), ...args] };
  }
  return { exe: shell[0], args: [...shell.slice(1), "-s", "--", ...args], input: readFileSync(script) };
}

function processRows(command, args, pattern) {
  return execFileSync(command, args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] })
    .split(/\r?\n/)
    .map((line) => line.match(pattern))
    .filter(Boolean)
    .map(([, id, parent, ...rest]) => ({ id: Number(id), parent: Number(parent), rest }));
}
function descendants(rows, start) {
  const tree = new Set([start]);
  for (let grown = true; grown; ) {
    grown = false;
    for (const row of rows) {
      if (!tree.has(row.id) && tree.has(row.parent)) {
        tree.add(row.id);
        grown = true;
      }
    }
  }
  return rows.filter((row) => tree.has(row.id));
}
function processTree(pid) {
  const lines = [];
  try {
    if (windows) {
      const script =
        '$ProgressPreference = "SilentlyContinue"; Get-CimInstance Win32_Process | ForEach-Object { "{0} {1} {2}" -f $_.ProcessId, $_.ParentProcessId, $_.CommandLine }';
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      const rows = processRows("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], /^(\d+) (\d+) (.*)$/);
      lines.push(...descendants(rows, pid).map((row) => `${row.id} ${row.rest[0]}`));
      if (msys) {
        const shellRows = processRows("ps", ["-a"], /^\s*(?:[A-Z]\s+)?(\d+)\s+(\d+)\s+\d+\s+(\d+)\s+\S+\s+\d+\s+\S+\s+(.*)$/);
        const own = shellRows.find((row) => Number(row.rest[0]) === pid);
        if (own) {
          lines.push(...descendants(shellRows, own.id).map((row) => `${row.rest[0]} ${row.rest[1]} (Git Bash process ${row.id})`));
        }
      }
    } else {
      const rows = processRows("ps", ["-A", "-o", "pid=,ppid=,args="], /^\s*(\d+)\s+(\d+)\s*(.*)$/);
      lines.push(...descendants(rows, pid).map((row) => `${row.id} ${row.rest[0]}`));
    }
  } catch (error) {
    lines.push(`the processes could not be listed: ${error.message}`);
  }
  return lines.join("\n");
}
export function run(exe, args, { env, input, timeout = 180_000, onSpawn, group = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: group });
    onSpawn?.(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      const running = processTree(child.pid);
      child.kill();
      reject(new Error(`${exe} ${args.join(" ")} did not finish:\n${stdout}\n${stderr}\nStill running:\n${running}`));
    }, timeout);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, output: stdout + stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

export function install(box, server, options = {}) {
  const { exe, args, input } = command(scripts.install, optionArgs(options), options.mode, options.prelude);
  return run(options.wrap ?? exe, options.wrap ? [exe, ...args] : args, {
    env: baseEnv(box, server, options.env),
    input,
    onSpawn: options.onSpawn,
    group: options.group,
  });
}

export function uninstall(box, options = {}) {
  const { exe, args, input } = command(scripts.uninstall, optionArgs(options), options.mode);
  return run(options.wrap ?? exe, options.wrap ? [exe, ...args] : args, {
    env: baseEnv(box, null, options.env),
    input,
    onSpawn: options.onSpawn,
    group: options.group,
  });
}

// Under Git Bash on the windows-latest runners, random tests pause for 20 to 95
// seconds (seen in three CI runs, never locally or in a sampled run; the cause is
// not known), so a barrier waits longer there.
const barrierTimeout = msys ? 150_000 : 60_000;

export function arm(box, point, version, match = "") {
  const name = join(box.barriers, `${point}-${version}`);
  rmSync(`${name}.reached`, { force: true });
  rmSync(`${name}.release`, { force: true });
  writeFileSync(`${name}.armed`, match);
  return {
    async reached(timeout = barrierTimeout) {
      const deadline = Date.now() + timeout;
      while (!existsSync(`${name}.reached`)) {
        if (Date.now() > deadline) {
          throw new Error(`nothing reached the ${point} barrier of ${version}\nRunning:\n${processTree(process.pid)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return readFileSync(`${name}.reached`, "utf8").trim();
    },
    release() {
      writeFileSync(`${name}.release`, "");
    },
  };
}

function releaseAll(box) {
  if (!existsSync(box.barriers)) {
    return;
  }
  for (const entry of readdirSync(box.barriers)) {
    const match = /^(.*)\.(armed|reached|claimed\.\d+)$/.exec(entry);
    if (match) {
      writeFileSync(join(box.barriers, `${match[1]}.release`), "");
    }
  }
}

export function match(kind, path) {
  return `${kind}:${powershell ? path : shellPath(path)}`;
}

function functionsOf(source, names, pattern) {
  return names.map((name) => {
    const found = pattern(name).exec(source);
    if (!found) {
      throw new Error(`function ${name} not found`);
    }
    return found[0];
  });
}

export function shellFunctions(file, names) {
  const source = readFileSync(join(root, file), "utf8");
  return functionsOf(source, names, (name) => new RegExp(String.raw`^${name}\(\) \{\n[\s\S]*?^\}\n`, "m"));
}

export function powershellFunctions(file, names) {
  const source = readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
  return functionsOf(
    source,
    names,
    (name) => new RegExp(String.raw`^( +)function ${name}\b[^\n]*\{\n[\s\S]*?^\1\}\n`, "m"),
  );
}

export function binaryEnv(box, extra = {}) {
  return baseEnv(box, null, extra);
}

export function installedVersion(path) {
  if (!existsSync(path)) {
    return null;
  }
  const [exe, args] = msys ? ["sh", [shellPath(path), "--version"]] : [path, ["--version"]];
  try {
    return execFileSync(exe, args, { encoding: "utf8", env: { ...process.env, STUB_FAIL_AT: "" } }).trim();
  } catch {
    return "unrunnable";
  }
}
