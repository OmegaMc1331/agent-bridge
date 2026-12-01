import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { windows } from "./fixtures.mjs";

export const root = fileURLToPath(new URL("../..", import.meta.url));
export const kind = process.env.INSTALLER ?? (windows ? "powershell" : "sh");
export const powershell = kind === "powershell" || kind === "pwsh";
export const shell = (process.env.INSTALLER_SHELL ?? "sh").split(" ").filter(Boolean);
const scripts = {
  install: join(root, powershell ? "install.ps1" : "install.sh"),
  uninstall: join(root, powershell ? "uninstall.ps1" : "uninstall.sh"),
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
  };
  for (const dir of [box.home, box.tmp, box.stubs, box.localAppData]) {
    mkdirSync(dir, { recursive: true });
  }
  box.defaultDir = powershell ? join(box.localAppData, "AgentBridge", "bin") : join(box.home, ".local", "bin");
  box.binary = (dir = box.defaultDir) => join(dir, executableName());
  const deferred = [];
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

function baseEnv(box, server, extra) {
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
  } else {
    env.HOME = shellPath(box.home);
    env.TMPDIR = shellPath(box.tmp);
    env.SHELL = "/bin/bash";
    env.AGENT_BRIDGE_HOME = shellPath(box.data);
    delete env.XDG_CONFIG_HOME;
    delete env.ZDOTDIR;
  }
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

export function run(exe, args, { env, input, timeout = 180_000, onSpawn, group = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: group });
    onSpawn?.(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${exe} ${args.join(" ")} did not finish:\n${stdout}\n${stderr}`));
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
  return run(exe, args, { env: baseEnv(box, server, options.env), input, onSpawn: options.onSpawn, group: options.group });
}

export function uninstall(box, options = {}) {
  const { exe, args, input } = command(scripts.uninstall, optionArgs(options), options.mode);
  return run(exe, args, { env: baseEnv(box, null, options.env), input });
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
