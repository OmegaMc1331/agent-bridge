import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tarGz, zip } from "./archives.mjs";

export const windows = process.platform === "win32";
const windowsStub = windows && (process.env.INSTALLER ?? "powershell") !== "sh";

export function hostTarget() {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "win32") {
    return "x86_64-pc-windows-msvc";
  }
  if (process.platform === "darwin") {
    return `${arch}-apple-darwin`;
  }
  return `${arch}-unknown-linux-gnu`;
}

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function checksums(assets) {
  return Buffer.from(
    Object.entries(assets)
      .map(([name, data]) => `${sha256(data)}  ${name}\n`)
      .join(""),
  );
}

function unixStub(version, { broken = false, versionExit = 0, padding = 0 } = {}) {
  return `#!/bin/sh
version=${version}
pause() {
  dir=\${STUB_BARRIER:-}
  [ -n "$dir" ] || return 0
  name="$1-$version"
  [ -f "$dir/$name.armed" ] || return 0
  match=$(cat "$dir/$name.armed" 2>/dev/null)
  case "$match" in
  "" | "path:$0" | "dir:\${0%/*}") ;;
  *) return 0 ;;
  esac
  mv "$dir/$name.armed" "$dir/$name.claimed.$$" 2>/dev/null || return 0
  # The real binary ends on SIGINT. bash 3.2, the /bin/sh of macOS, carries on after
  # SIGINT when a foreground command it waits for exits normally, as sleep or the
  # mv below can just after a test sends it, even with SIGINT trapped. So the stub
  # traps SIGINT before the barrier is reached and ends by it, and runs mv and sleep
  # in the background and waits for them with the wait builtin, which a trapped
  # signal interrupts at once. Trapped after the mv, SIGINT sent as soon as the
  # barrier appeared was missed 616 times in 800 on the macOS runners; trapped
  # before an mv run in the foreground, 3 times in 8,000; with both in the background,
  # never in 24,000.
  trap 'trap - INT; kill -s INT $$' INT
  printf '%s\\n' "$0" >"$dir/$name.reaching.$$"
  mv "$dir/$name.reaching.$$" "$dir/$name.reached" &
  wait $!
  waited=0
  while [ ! -e "$dir/$name.release" ] && [ "$waited" -lt 2400 ]; do
    sleep 0.05 &
    wait $!
    waited=$((waited + 1))
  done
  trap - INT
}
case "$1" in
--version)
  pause version
  if [ "${broken ? 1 : 0}" = 1 ]; then exit 1; fi
  if [ "$0" = "\${STUB_FAIL_AT:-}" ] && [ "\${STUB_FAIL_VERSION:-}" = "$version" ]; then exit 1; fi
  echo "agent-bridge $version"
  exit ${versionExit}
  ;;
status)
  pause status
  if [ -n "\${STUB_RUNNING:-}" ] && [ -f "$STUB_RUNNING" ]; then
    echo "{\\"running\\":true,\\"pid\\":4242,\\"version\\":\\"$(cat "$STUB_RUNNING")\\"}"
    exit 0
  fi
  echo '{"running":false}'
  exit 3
  ;;
*)
  exit 2
  ;;
esac
${padding ? `# ${"x".repeat(padding)}` : ""}
`;
}

function windowsStubSource(version, { broken = false, versionExit = 0 } = {}) {
  return `using System;
using System.IO;
using System.Threading;
public static class Program {
    const string Version = "${version}";
    static bool broken = ${broken ? "true" : "false"};
    static int versionExit = ${versionExit};
    static string Self { get { return Path.GetFullPath(System.Reflection.Assembly.GetExecutingAssembly().Location); } }
    static bool Matches(string match) {
        if (match.Length == 0) return true;
        if (match.StartsWith("path:")) return string.Equals(Path.GetFullPath(match.Substring(5)), Self, StringComparison.OrdinalIgnoreCase);
        if (match.StartsWith("dir:")) return string.Equals(Path.GetFullPath(match.Substring(4)).TrimEnd('\\\\'), Path.GetDirectoryName(Self), StringComparison.OrdinalIgnoreCase);
        return false;
    }
    static void Pause(string point) {
        string dir = Environment.GetEnvironmentVariable("STUB_BARRIER");
        if (string.IsNullOrEmpty(dir)) return;
        string name = Path.Combine(dir, point + "-" + Version);
        string match;
        try { match = File.ReadAllText(name + ".armed").Trim(); } catch (Exception) { return; }
        if (!Matches(match)) return;
        int id = System.Diagnostics.Process.GetCurrentProcess().Id;
        try { File.Move(name + ".armed", name + ".claimed." + id); } catch (Exception) { return; }
        File.WriteAllText(name + ".reaching." + id, Self);
        File.Move(name + ".reaching." + id, name + ".reached");
        for (int waited = 0; waited < 2400 && !File.Exists(name + ".release"); waited++) Thread.Sleep(50);
    }
    public static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--version") {
            Pause("version");
            if (broken) return 1;
            string failAt = Environment.GetEnvironmentVariable("STUB_FAIL_AT");
            if (!string.IsNullOrEmpty(failAt) && string.Equals(Path.GetFullPath(failAt), Self, StringComparison.OrdinalIgnoreCase)
                && Environment.GetEnvironmentVariable("STUB_FAIL_VERSION") == Version) return 1;
            Console.WriteLine("agent-bridge " + Version);
            return versionExit;
        }
        if (args.Length == 2 && args[0] == "status" && args[1] == "--json") {
            Pause("status");
            string running = Environment.GetEnvironmentVariable("STUB_RUNNING");
            if (!string.IsNullOrEmpty(running) && File.Exists(running)) {
                Console.WriteLine("{\\"running\\":true,\\"pid\\":4242,\\"version\\":\\"" + File.ReadAllText(running).Trim() + "\\"}");
                return 0;
            }
            Console.WriteLine("{\\"running\\":false}");
            return 3;
        }
        return 2;
    }
}
`;
}

export function stubBinary(cache, version, { broken = false, versionExit = 0, padding = 0 } = {}) {
  if (!windowsStub) {
    return Buffer.from(unixStub(version, { broken, versionExit, padding }));
  }
  const variant = `${version}${broken ? "-broken" : ""}${versionExit ? `-exit${versionExit}` : ""}`;
  return readFileSync(
    compile(cache, `stub-${variant}.exe`, windowsStubSource(version, { broken, versionExit })),
  );
}

function compile(cache, name, source) {
  mkdirSync(cache, { recursive: true });
  const output = join(cache, name);
  if (!existsSync(output)) {
    writeFileSync(`${output}.cs`, source);
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:STUB_SOURCE)) -OutputAssembly $env:STUB_OUTPUT -OutputType ConsoleApplication",
      ],
      { env: { ...process.env, STUB_SOURCE: `${output}.cs`, STUB_OUTPUT: output }, stdio: "pipe" },
    );
    if (!existsSync(output)) {
      throw new Error(
        `compiling ${output} reported success but left no file; an antivirus may have removed it`,
      );
    }
  }
  return output;
}

const consoleSignaller = `using System;
using System.Runtime.InteropServices;
public static class Program {
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint processId);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint processGroupId);
    public static int Main(string[] args) {
        FreeConsole();
        if (!AttachConsole(uint.Parse(args[0]))) {
            Console.Error.WriteLine("AttachConsole failed: " + Marshal.GetLastWin32Error());
            return 2;
        }
        SetConsoleCtrlHandler(IntPtr.Zero, true);
        if (!GenerateConsoleCtrlEvent(0, 0)) {
            return 3;
        }
        FreeConsole();
        return 0;
    }
}
`;

const consoleLauncher = `using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class Program {
    delegate bool Handler(uint type);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(Handler handler, bool add);
    static readonly Handler Ignore = type => true;
    static string Next(string line, out string token) {
        line = line.TrimStart();
        int end;
        if (line.Length > 0 && line[0] == '"') {
            end = line.IndexOf('"', 1);
            token = line.Substring(1, end - 1);
            end++;
        } else {
            end = line.IndexOf(' ');
            if (end < 0) { end = line.Length; }
            token = line.Substring(0, end);
        }
        return line.Substring(end);
    }
    public static int Main() {
        SetConsoleCtrlHandler(IntPtr.Zero, false);
        SetConsoleCtrlHandler(Ignore, true);
        string self;
        string exe;
        string arguments = Next(Next(Environment.CommandLine, out self), out exe).TrimStart();
        ProcessStartInfo info = new ProcessStartInfo(exe, arguments);
        info.UseShellExecute = false;
        using (Process child = Process.Start(info)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
`;

export function consoleHost(cache) {
  return compile(cache, "console-host.exe", consoleLauncher);
}

export function ctrlC(cache, pid) {
  const helper = compile(cache, "console-ctrl-c.exe", consoleSignaller);
  execFileSync(helper, [String(pid)], { stdio: "pipe", windowsHide: true });
}

export function folderName(tag, target) {
  return `agent-bridge-${tag}-${target}`;
}

export function archiveName(tag, target) {
  return `${folderName(tag, target)}.${target.includes("windows") ? "zip" : "tar.gz"}`;
}

export function packEntries(target, entries) {
  return target.includes("windows") ? zip(entries) : tarGz(entries);
}

export function standardEntries(tag, target, binary) {
  const folder = folderName(tag, target);
  const executable = target.includes("windows") ? "agent-bridge.exe" : "agent-bridge";
  return [
    { name: `${folder}/`, type: "dir" },
    { name: `${folder}/${executable}`, type: "file", data: binary, mode: 0o755 },
    { name: `${folder}/README.md`, type: "file", data: "# Agent Bridge\n" },
    { name: `${folder}/LICENSE`, type: "file", data: "MIT License\n" },
    { name: `${folder}/CHANGELOG.md`, type: "file", data: "# Changelog\n" },
  ];
}

export function release(tag, target, binary, { entries } = {}) {
  const name = archiveName(tag, target);
  const archive = packEntries(target, entries ?? standardEntries(tag, target, binary));
  return { [name]: archive, SHA256SUMS: checksums({ [name]: archive }) };
}

export function loadReleaseDir(dir) {
  if (!dir) {
    return null;
  }
  const assets = {};
  let tag = null;
  for (const name of readdirSync(dir)) {
    assets[name] = readFileSync(join(dir, name));
    const match = /^agent-bridge-(v[^-]+(?:-[0-9A-Za-z.]+)?)-(x86_64|aarch64)-/.exec(name);
    if (match) {
      tag = match[1];
    }
  }
  if (!tag || !assets.SHA256SUMS) {
    throw new Error(`${dir} does not hold release archives and SHA256SUMS`);
  }
  return { tag, version: tag.slice(1), assets };
}
