#!/usr/bin/env node
// Counts, over every Playwright JSON report in a folder, how each test ended, and lists the first
// lines of each failure. Exits with 1 when a test failed.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2];
const tally = new Map();
const failures = [];
let reports = 0;

function visit(suite, file, titles = []) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const key = [...titles, spec.title].join(" › ");
      const counts = tally.get(key) ?? { passed: 0, failed: 0, timedOut: 0, skipped: 0, interrupted: 0 };
      for (const result of test.results ?? []) {
        counts[result.status] = (counts[result.status] ?? 0) + 1;
        if (result.status === "failed" || result.status === "timedOut") {
          const message = (result.error?.message ?? result.errors?.[0]?.message ?? "").replace(/\u001b\[[0-9;]*m/g, "");
          failures.push(`${file}: ${key} (repeat ${String(result.repeatEachIndex ?? test.repeatEachIndex ?? 0)}): ${message.split("\n").slice(0, 6).join(" | ")}`);
        }
      }
      tally.set(key, counts);
    }
  }
  for (const child of suite.suites ?? []) visit(child, file, child.title && !child.title.endsWith(".ts") ? [...titles, child.title] : titles);
}

for (const name of readdirSync(folder).filter((entry) => entry.endsWith(".json")).sort()) {
  let report;
  try {
    report = JSON.parse(readFileSync(join(folder, name), "utf8"));
  } catch {
    failures.push(`${name}: not a complete report`);
    continue;
  }
  reports += 1;
  for (const suite of report.suites ?? []) visit(suite, name);
}

console.log(`${String(reports)} reports`);
for (const [title, counts] of tally) {
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${status} ${String(count)}`);
  console.log(`${title}: ${parts.join(", ")}`);
}
if (failures.length > 0) {
  console.log(`\n${String(failures.length)} failures:`);
  for (const failure of failures) console.log(`- ${failure}`);
}
process.exitCode = failures.length > 0 ? 1 : 0;
