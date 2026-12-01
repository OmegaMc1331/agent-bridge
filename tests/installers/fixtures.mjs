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

function unixStub(version, broken) {
  return `#!/bin/sh
case "$1" in
--version)
  if [ "${broken ? 1 : 0}" = 1 ]; then exit 1; fi
  if [ "$0" = "\${STUB_FAIL_AT:-}" ] && [ "\${STUB_FAIL_VERSION:-}" = "${version}" ]; then exit 1; fi
  echo "agent-bridge ${version}"
  ;;
status)
  echo '{"running":false}'
  exit 3
  ;;
*)
  exit 2
  ;;
esac
`;
}

function windowsStubSource(version, broken) {
  return `using System;
public static class Program {
    static bool broken = ${broken ? "true" : "false"};
    public static int Main(string[] args) {
        string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
        if (args.Length == 1 && args[0] == "--version") {
            if (broken) return 1;
            string failAt = Environment.GetEnvironmentVariable("STUB_FAIL_AT");
            if (!string.IsNullOrEmpty(failAt) && string.Equals(failAt, self, StringComparison.OrdinalIgnoreCase)
                && Environment.GetEnvironmentVariable("STUB_FAIL_VERSION") == "${version}") return 1;
            Console.WriteLine("agent-bridge ${version}");
            return 0;
        }
        if (args.Length == 2 && args[0] == "status" && args[1] == "--json") {
            Console.WriteLine("{\\"running\\":false}");
            return 3;
        }
        return 2;
    }
}
`;
}

export function stubBinary(cache, version, { broken = false } = {}) {
  if (!windowsStub) {
    return Buffer.from(unixStub(version, broken));
  }
  mkdirSync(cache, { recursive: true });
  const output = join(cache, `stub-${version}${broken ? "-broken" : ""}.exe`);
  if (!existsSync(output)) {
    const source = `${output}.cs`;
    writeFileSync(source, windowsStubSource(version, broken));
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:STUB_SOURCE)) -OutputAssembly $env:STUB_OUTPUT -OutputType ConsoleApplication",
      ],
      { env: { ...process.env, STUB_SOURCE: source, STUB_OUTPUT: output }, stdio: "pipe" },
    );
  }
  return readFileSync(output);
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
