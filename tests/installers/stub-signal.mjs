// Measures how often the installer test stub misses SIGINT at a barrier. The stub
// is the one the installer tests use, run by each shell given, inside a command
// substitution as install.sh runs it. SIGINT goes to the process group as soon as
// the barrier is reached, as the interruption tests send it.
//
//   node tests/installers/stub-signal.mjs <runs> <shell>...
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stubBinary } from "./fixtures.mjs";

const [runsArgument, ...shells] = process.argv.slice(2);
const runs = Number(runsArgument);
if (!Number.isInteger(runs) || runs < 1 || shells.length === 0) {
  console.error("usage: node tests/installers/stub-signal.mjs <runs> <shell>...");
  process.exit(2);
}

const base = mkdtempSync(join(tmpdir(), "stub-signal-"));
const stub = join(base, "agent-bridge");
writeFileSync(stub, stubBinary(join(base, "cache"), "1.0.0"), { mode: 0o755 });
const outer = 'trap "exit 130" INT; out=$($STUB_SHELL "$0" --version); echo "$out"';
const traces = [];

function group(pgid) {
  const listing = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat=,command="], { encoding: "utf8" });
  return listing
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[2] === String(pgid))
    .map(([pid, ppid, , stat, ...command]) => `${pid}<${ppid} ${stat} ${command.join(" ")}`);
}

async function trial(shell, index, polling) {
  const dir = join(base, `${shell.replace(/\W+/g, "-")}-${polling}-${index}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "version-1.0.0.armed"), "");
  const child = spawn("/bin/sh", ["-c", outer, stub], {
    env: { ...process.env, STUB_BARRIER: dir, STUB_SHELL: shell },
    detached: true,
    stdio: "ignore",
  });
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve(code ?? signal)));
  const mark = join(dir, "version-1.0.0.reached");
  const deadline = Date.now() + 10_000;
  while (!existsSync(mark) && Date.now() < deadline) {
    if (polling === "poll") await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (!existsSync(mark)) {
    process.kill(-child.pid, "SIGKILL");
    await ended;
    return "never reached";
  }
  process.kill(-child.pid, "SIGINT");
  const result = await Promise.race([
    ended,
    new Promise((resolve) => setTimeout(() => resolve("missed"), 3000)),
  ]);
  if (result === "missed") {
    traces.push(
      `shell=${JSON.stringify(shell)} polling=${polling} run=${index} files=${readdirSync(dir).join(",")} processes=${group(child.pid).join(" | ")}`,
    );
    process.kill(-child.pid, "SIGKILL");
    await ended;
  }
  return result;
}

let missed = 0;
try {
  for (const shell of shells) {
    for (const polling of ["tight", "poll"]) {
      const outcomes = {};
      const first = [];
      for (let index = 0; index < runs; index += 1) {
        const outcome = String(await trial(shell, index, polling));
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        if (outcome === "missed" || outcome === "never reached") first.push(index);
      }
      const misses = (outcomes.missed ?? 0) + (outcomes["never reached"] ?? 0);
      missed += misses;
      console.log(
        `STUB shell=${JSON.stringify(shell)} polling=${polling} runs=${runs} missed=${misses} outcomes=${JSON.stringify(outcomes)}${first.length > 0 ? ` at=${first.slice(0, 10).join(",")}` : ""}`,
      );
    }
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
for (const trace of traces.slice(0, 10)) console.log(`MISSED ${trace}`);
process.exitCode = missed > 0 ? 1 : 0;
