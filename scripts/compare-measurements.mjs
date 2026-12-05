#!/usr/bin/env node
// Compares runs of scripts/measure.mjs made with two builds on one machine.
//
//   node scripts/compare-measurements.mjs --before a.json,b.json --after c.json,d.json [--out comparison.json]
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { percentile, round } from "./harness.mjs";

const { values: options } = parseArgs({
  options: {
    before: { type: "string" },
    after: { type: "string" },
    threshold: { type: "string", default: "10" },
    out: { type: "string" },
  },
});
if (!options.before || !options.after) {
  console.error("usage: node scripts/compare-measurements.mjs --before <files> --after <files> [--out file]");
  process.exit(2);
}

const METRICS = [
  ["startup p50 (ms)", (r) => r.startupMs.p50, "lower"],
  ["idle RSS (MiB)", (r) => r.idle.rssMiB, "lower"],
  ["idle CPU (%)", (r) => r.idle.cpuPercent, "lower"],
  ["RSS with 1 session (MiB)", (r) => r.memory?.oneSessionMiB, "lower"],
  ["RSS with 4 sessions (MiB)", (r) => r.memory?.fourSessionsMiB, "lower"],
  ["RSS with sessions (MiB)", (r) => r.withSessions.rssMiB, "lower"],
  ["CPU with sessions (%)", (r) => r.withSessions.cpuPercent, "lower"],
  ["keystroke to echo p50 (ms)", (r) => r.inputEchoMs.p50, "lower"],
  ["keystroke to echo p95 (ms)", (r) => r.inputEchoMs.p95, "lower"],
  ["keystroke to echo p99 (ms)", (r) => r.inputEchoMs.p99, "lower"],
  ["reconnection p50 (ms)", (r) => r.reconnectMs?.p50, "lower"],
  ["output throughput (MiB/s)", (r) => r.throughput.mibPerSecond, "higher"],
  ["full snapshot p50 (ms)", (r) => r.snapshot?.ms.p50, "lower"],
  ["burst alone p50 (ms)", (r) => r.slowClient?.aloneMs.p50, "lower"],
  ["burst, stalled client p50 (ms)", (r) => r.slowClient?.stalledMs.p50, "lower"],
  ["restore during burst p50 (ms)", (r) => r.restoration?.restoreMs.p50, "lower"],
  ["RSS after the flood (MiB)", (r) => r.throughput.rssAfterMiB, "lower"],
  ["create/stop/delete p50 (ms)", (r) => r.createStopDelete.cycleMs.p50, "lower"],
  ["create/stop/delete p95 (ms)", (r) => r.createStopDelete.cycleMs.p95, "lower"],
  ["RSS after the cycles (MiB)", (r) => r.createStopDelete.rssAfterMiB, "lower"],
  ["stop with sessions (ms)", (r) => r.shutdown.ms, "lower"],
];
const ABSOLUTE_NOISE = { "idle CPU (%)": 0.5, "CPU with sessions (%)": 0.5 };

const load = (list) => list.split(",").map((file) => JSON.parse(readFileSync(file, "utf8")));
const before = load(options.before);
const after = load(options.after);
const threshold = Number(options.threshold);

function variation(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (mean === 0) return 0;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return (Math.sqrt(variance) / Math.abs(mean)) * 100;
}

const rows = METRICS.map(([name, pick, better]) => {
  const a = before.map(pick).filter((value) => value !== null && value !== undefined);
  const b = after.map(pick).filter((value) => value !== null && value !== undefined);
  if (a.length === 0 || b.length === 0) return null;
  const medianBefore = percentile(a, 50);
  const medianAfter = percentile(b, 50);
  const change = medianBefore === 0 ? 0 : ((medianAfter - medianBefore) / Math.abs(medianBefore)) * 100;
  const worse = better === "lower" ? change > threshold : change < -threshold;
  const noise = ABSOLUTE_NOISE[name] ?? 0;
  const regression = worse && Math.abs(medianAfter - medianBefore) > noise;
  const spread = round(Math.max(variation(a), variation(b)));
  return {
    name,
    better,
    before: { median: medianBefore, p95: percentile(a, 95), runs: a.length, cv: round(variation(a)) },
    after: { median: medianAfter, p95: percentile(b, 95), runs: b.length, cv: round(variation(b)) },
    changePercent: round(change),
    stable: spread <= threshold,
    regression,
  };
}).filter(Boolean);

const pad = (value, width) => String(value).padStart(width);
console.log(
  `${before[0].version} (${before.length} runs) against ${after[0].version} (${after.length} runs) on ${after[0].machine.os} (${after[0].machine.arch})`,
);
console.log(
  `${"metric".padEnd(32)}${pad("before p50", 12)}${pad("p95", 10)}${pad("after p50", 12)}${pad("p95", 10)}${pad("change", 10)}${pad("cv", 8)}`,
);
for (const row of rows) {
  console.log(
    `${row.name.padEnd(32)}${pad(row.before.median, 12)}${pad(row.before.p95, 10)}${pad(row.after.median, 12)}${pad(row.after.p95, 10)}${pad(`${row.changePercent}%`, 10)}${pad(`${Math.max(row.before.cv, row.after.cv)}%`, 8)}${row.regression ? (row.stable ? "  regression" : "  above threshold, unstable") : ""}`,
  );
}
if (options.out) {
  writeFileSync(
    options.out,
    `${JSON.stringify({ before: before[0].version, after: after[0].version, machine: after[0].machine, threshold, rows }, null, 2)}\n`,
  );
}
