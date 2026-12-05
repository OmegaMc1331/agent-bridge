import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { kind, powershell, powershellFunctions, root, shell, shellFunctions } from "./harness.mjs";

const shellShared = [
  "stdout_gone",
  "say",
  "begin",
  "detail",
  "die",
  "on_signal",
  "matches",
  "pretty",
  "find_sha_tool",
  "sha256_of",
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
  "lock_install_dir",
  "lock_path_files",
  "unlock_path_files",
  "path_lock_note",
  "create_file",
  "journal_value",
  "read_journal",
  "recover_legacy",
  "close_journal",
  "recover",
  "recover_or_die",
  "running_pid",
  "stop_command",
  "ensure_not_running",
  "quote_sh",
  "quote_fish",
];

const powershellShared = [
  "Write-Line",
  "Write-Step",
  "Complete-Step",
  "Exit-WithError",
  "Test-InstallerError",
  "Get-ErrorMessage",
  "Test-PathEntry",
  "Invoke-Binary",
  "Get-FileSha256",
  "Test-Link",
  "Invoke-WithRetry",
  "Lock-InstallDir",
  "Unlock-InstallDir",
  "Read-Journal",
  "Restore-LegacyBackup",
  "Clear-Leftover",
  "Close-Journal",
  "Repair-Transaction",
  "Repair-InstallDir",
  "Get-StopCommand",
  "Test-InUse",
  "Assert-NotRunning",
  "Enter-PathLock",
  "Exit-PathLock",
  "Send-EnvironmentChange",
];

const source = (name) => readFileSync(join(root, name), "utf8").replace(/\r\n/g, "\n");

test("install.sh and uninstall.sh carry the same lock, journal and recovery code", () => {
  const installer = shellFunctions("install.sh", shellShared);
  const uninstaller = shellFunctions("uninstall.sh", shellShared);
  shellShared.forEach((name, index) => assert.equal(uninstaller[index], installer[index], `${name} differs`));
});

test("install.ps1 and uninstall.ps1 carry the same lock, journal and recovery code", () => {
  const installer = powershellFunctions("install.ps1", powershellShared);
  const uninstaller = powershellFunctions("uninstall.ps1", powershellShared);
  powershellShared.forEach((name, index) =>
    assert.equal(uninstaller[index], installer[index], `${name} differs`),
  );
});

test("the four scripts use the same lock, journal and recovery page", () => {
  for (const name of ["install.sh", "uninstall.sh", "install.ps1", "uninstall.ps1"]) {
    const text = source(name);
    assert.ok(text.includes(".agent-bridge-install.lock"), `${name} names the lock`);
    assert.ok(text.includes(".agent-bridge-install.journal"), `${name} names the journal`);
    assert.ok(text.includes("agent-bridge-install-journal"), `${name} checks the journal format`);
    assert.ok(
      text.includes("blob/main/docs/installer-transactions.md"),
      `${name} points to the recovery page`,
    );
  }
  for (const key of ["phase", "previous", "previous_sha256", "target", "target_sha256", "staged", "backup"]) {
    assert.match(source("install.sh"), new RegExp(`printf '${key}=%s\\\\n'`));
    assert.match(source("install.ps1"), new RegExp(`(\`n|")${key}=`));
  }
});

function code(name) {
  const text = source(name);
  if (name.endsWith(".sh")) {
    return text.replace(/^usage\(\) \{\n[\s\S]*?^\}\n/m, "").replace(/^\s*#.*$/gm, "");
  }
  return text.replace(/^ +function Show-Usage \{\n[\s\S]*?^ +\}\n/m, "").replace(/^\s*#.*$/gm, "");
}

test("the scripts run on their own, without other scripts or a build toolchain", () => {
  for (const name of ["install.sh", "uninstall.sh"]) {
    const text = code(name);
    assert.ok(!/^\s*(\.|source)\s+\S/m.test(text), `${name} sources nothing`);
    assert.ok(
      !/\b(python3?|node|perl|ruby|jq|cargo|rustc)\b/.test(text),
      `${name} needs no interpreter or toolchain`,
    );
    assert.ok(!/\b(curl|wget)\b[^\n]*\|\s*\w*sh\b/.test(text), `${name} pipes no download into a shell`);
    assert.ok(!/^\s*sudo\s|[;&|]\s*sudo\s/m.test(text), `${name} never runs sudo`);
  }
  for (const name of ["install.ps1", "uninstall.ps1"]) {
    const text = code(name);
    assert.ok(
      !/\b(Invoke-Expression|iex|Invoke-RestMethod|irm|Invoke-WebRequest|iwr)\b/i.test(text),
      `${name} downloads no code`,
    );
    assert.ok(!/\b(python|node|cargo|RunAs)\b/i.test(text), `${name} needs no toolchain or elevation`);
    assert.ok(/^[\x00-\x7f]*$/.test(source(name)), `${name} stays ASCII for Windows PowerShell 5.1`);
  }
});

const ordered = [
  "0.0.0",
  "0.0.1-0",
  "0.0.1",
  "0.2.0",
  "0.2.1-alpha",
  "0.2.1-alpha.1",
  "0.2.1-alpha.beta",
  "0.2.1-beta",
  "0.2.1-beta.2",
  "0.2.1-beta.11",
  "0.2.1-rc.1",
  "0.2.1",
  "0.2.2-0",
  "0.2.2-9",
  "0.2.2-10",
  "0.2.2-A",
  "0.2.2-a",
  "0.2.2-a-b",
  "0.2.2",
  "0.2.10",
  "0.10.0",
  "1.0.0-0.3.7",
  "1.0.0-x.7.z.92",
  "1.0.0-x-y-z.--",
  "1.0.0",
  "999999999.999999999.999999999",
];

const valid = [
  "0.2.1",
  "1.0.0-alpha",
  "1.0.0-0a",
  "1.0.0--",
  "1.0.0-x-y-z.--",
  "1.0.0-rc.1",
  "999999999.0.0",
];
const invalid = [
  "",
  "01.0.0",
  "1.02.0",
  "1.0.03",
  "1.0.0-01",
  "1.0.0-",
  "1.0.0+build",
  "1.0.0-alpha+001",
  "1.0",
  "1.0.0.0",
  "v1.0.0",
  "1.0.0-alpha..1",
  "1.0.0-é",
  "1234567890.0.0",
  " 1.0.0",
  "1.0.0 ",
  `1.0.0-${"a".repeat(60)}`,
];

function pairs() {
  const list = [];
  for (let i = 0; i < ordered.length; i++) {
    for (const step of [0, 1, 3, 7]) {
      if (i + step < ordered.length) {
        list.push([ordered[i], ordered[i + step], step === 0 ? "same" : "older"]);
        if (step) {
          list.push([ordered[i + step], ordered[i], "newer"]);
        }
      }
    }
  }
  return list;
}

function shellResults(lines, body) {
  const text = source("install.sh");
  const semver = /^SEMVER='[^']*'$/m.exec(text)[0];
  const script = [
    "nl='\n'",
    semver,
    ...shellFunctions("install.sh", ["matches", "compare_identifiers", "compare_versions"]),
    body,
  ].join("\n");
  const output = execFileSync(shell[0], [...shell.slice(1), "-c", script], {
    input: `${lines.join("\n")}\n`,
    encoding: "utf8",
  });
  return output.split("\n").slice(0, lines.length);
}

function powershellResults(lines, body) {
  const text = source("install.ps1");
  const semver = /^ +\$SemVer = '[^']*'$/m.exec(text)[0].trim();
  const script = [
    "$ErrorActionPreference = 'Stop'",
    semver,
    ...powershellFunctions("install.ps1", ["Compare-SemVer"]),
    "$lines = [IO.File]::ReadAllLines($env:AB_INPUT, [Text.Encoding]::UTF8)",
    body,
  ].join("\n");
  const input = join(mkdtempSync(join(tmpdir(), "ab-semver-")), "versions.txt");
  writeFileSync(input, lines.join("\n"));
  const exe = kind === "pwsh" ? "pwsh" : "powershell.exe";
  const output = execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, AB_INPUT: input },
    encoding: "utf8",
  });
  rmSync(dirname(input), { recursive: true, force: true });
  return output.replace(/\r/g, "").split("\n").slice(0, lines.length);
}

const target = powershell ? "install.ps1" : "install.sh";

test(`${target} orders versions by SemVer precedence`, () => {
  const list = pairs();
  const lines = list.map(([left, right]) => `${left} ${right}`);
  const results = powershell
    ? powershellResults(
        lines,
        "foreach ($line in $lines) { $a, $b = $line -split ' '; switch (Compare-SemVer $a $b) { 0 { 'same' } -1 { 'older' } 1 { 'newer' } } }",
      )
    : shellResults(
        lines,
        'while read -r left right; do compare_versions "$left" "$right"; echo "$order"; done',
      );
  list.forEach(([left, right, expected], index) => {
    assert.equal(results[index], expected, `${left} compared with ${right}`);
  });
});

test(`${target} accepts exactly the documented SemVer subset`, () => {
  const lines = [...valid, ...invalid];
  const results = powershell
    ? powershellResults(
        lines,
        "foreach ($line in $lines) { if ($line.Length -le 64 -and $line -cmatch $SemVer) { 'valid' } else { 'invalid' } }",
      )
    : shellResults(
        lines,
        'while IFS= read -r version; do if [ "${#version}" -le 64 ] && matches "$version" "$SEMVER"; then echo valid; else echo invalid; fi; done',
      );
  lines.forEach((version, index) => {
    assert.equal(results[index], index < valid.length ? "valid" : "invalid", JSON.stringify(version));
  });
});
