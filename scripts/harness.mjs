import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const suffix = process.platform === "win32" ? ".exe" : "";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const now = () => performance.now();
export const mib = (bytes) => (bytes === null ? null : Math.round((bytes / 1024 ** 2) * 10) / 10);
export const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

function binary(name, override, profile) {
  if (process.env[override]) return process.env[override];
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(Boolean);
  for (const target of targets) {
    const candidate = join(target, profile, `${name}${suffix}`);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    `no ${profile} build of ${name}; run cargo build${profile === "release" ? " --release" : ""} --workspace first`,
  );
}

export function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function cpuSeconds(text) {
  const [clock, fraction = "0"] = text.split(".");
  const parts = clock.split(/[:-]/).map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return seconds + Number(`0.${fraction}`);
}

const execFileAsync = promisify(execFile);

function windowsReading(pid) {
  const script = `$p = Get-Process -Id ${pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64) $($p.TotalProcessorTime.TotalMilliseconds) $($p.HandleCount) $($p.PeakWorkingSet64)"`;
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

function windowsFigures(out, handles) {
  const [rss, privateBytes, cpuMs, handleCount, peak] = out
    .trim()
    .split(/\s+/)
    .map((value) => Number(value.replace(",", ".")));
  return { rss, privateBytes, cpuMs, peak, handles: handles ? handleCount : null };
}

function psFigures(out, listed) {
  const [rssKib, time] = out.trim().split(/\s+/);
  return {
    rss: Number(rssKib) * 1024,
    privateBytes: null,
    cpuMs: cpuSeconds(time) * 1000,
    peak: null,
    handles: listed === null ? null : listed.trim().split("\n").length - 1,
  };
}

export function processSample(pid, { handles = false } = {}) {
  if (process.platform === "win32") {
    return windowsFigures(execFileSync("powershell", windowsReading(pid), { encoding: "utf8" }), handles);
  }
  if (process.platform === "linux") {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const kib = (field) => Number(new RegExp(`${field}:\\s+(\\d+)`).exec(status)?.[1] ?? 0) * 1024;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100;
    const cpuMs = ((Number(fields[11]) + Number(fields[12])) * 1000) / hz;
    return {
      rss: kib("VmRSS"),
      privateBytes: kib("RssAnon"),
      cpuMs,
      peak: kib("VmHWM"),
      handles: handles ? readdirSync(`/proc/${pid}/fd`).length : null,
    };
  }
  const out = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" });
  const listed = handles ? spawnSync("lsof", ["-p", String(pid)], { encoding: "utf8" }) : null;
  return psFigures(out, listed?.status === 0 ? listed.stdout : null);
}

// The same figures, read without holding up the process that asks: a harness
// timing something meanwhile would count the reading in it. PowerShell takes
// a quarter of a second to start, and seconds at times on a hosted runner.
export async function processSampleAsync(pid, { handles = false } = {}) {
  if (process.platform === "win32") {
    const { stdout } = await execFileAsync("powershell", windowsReading(pid), { encoding: "utf8" });
    return windowsFigures(stdout, handles);
  }
  if (process.platform === "linux") return processSample(pid, { handles });
  const { stdout } = await execFileAsync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" });
  const listed = handles
    ? await execFileAsync("lsof", ["-p", String(pid)], { encoding: "utf8" }).catch(() => null)
    : null;
  return psFigures(stdout, listed?.stdout ?? null);
}

export async function cpuOver(pid, ms) {
  const before = processSample(pid);
  const start = now();
  await sleep(ms);
  const after = processSample(pid);
  const elapsed = now() - start;
  return { ...after, cpuPercent: ((after.cpuMs - before.cpuMs) / elapsed) * 100 };
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

export function distribution(values) {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    // Not Math.max(...values): hours of echoes are more arguments than a call takes.
    max: values.reduce((max, value) => Math.max(max, value), -Infinity),
  };
}

// Latencies counted in buckets 1% wide from 10 µs up, so that hours of measurements hold constant
// memory. A percentile is the upper edge of its bucket, at most 1% above the nearest-rank value that
// distribution() gives; the count and the maximum are exact.
export class LatencyHistogram {
  static FLOOR_MS = 0.01;
  static GROWTH = 1.01;

  constructor() {
    this.buckets = new Map();
    this.count = 0;
    this.max = -Infinity;
  }

  record(ms) {
    const ratio = ms / LatencyHistogram.FLOOR_MS;
    const bucket = ratio <= 1 ? 0 : Math.ceil(Math.log(ratio) / Math.log(LatencyHistogram.GROWTH));
    this.buckets.set(bucket, (this.buckets.get(bucket) ?? 0) + 1);
    this.count += 1;
    this.max = Math.max(this.max, ms);
  }

  percentile(p) {
    const rank = Math.max(1, Math.ceil((p / 100) * this.count));
    let seen = 0;
    for (const bucket of [...this.buckets.keys()].sort((a, b) => a - b)) {
      seen += this.buckets.get(bucket);
      if (seen >= rank) return Math.min(LatencyHistogram.FLOOR_MS * LatencyHistogram.GROWTH ** bucket, this.max);
    }
    return this.max;
  }

  summary() {
    if (this.count === 0) return null;
    return { count: this.count, p50: this.percentile(50), p95: this.percentile(95), p99: this.percentile(99), max: this.max };
  }
}

export function machine() {
  let commit = null;
  try {
    commit = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    commit = null;
  }
  return {
    os: `${os.type()} ${os.release()}`,
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model.trim() ?? "unknown",
    cores: os.cpus().length,
    memoryGiB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    commit,
  };
}

export function createHarness(prefix, { profile = "release" } = {}) {
  const bridge = binary("agent-bridge", "AGENT_BRIDGE_BIN", profile);
  const fixture = binary("bridge-fixture", "BRIDGE_FIXTURE_BIN", profile);
  const home = mkdtempSync(join(os.tmpdir(), prefix));
  const data = join(home, "data");
  const env = { ...process.env, AGENT_BRIDGE_HOME: data };
  delete env.AGENT_BRIDGE_PORT;
  delete env.AGENT_BRIDGE_LOG;

  function cli(args) {
    const result = spawnSync(bridge, args, { env, encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`agent-bridge ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
    }
    return result.stdout;
  }

  function daemonInfo() {
    return JSON.parse(readFileSync(join(data, "daemon.json"), "utf8"));
  }

  async function api(method, path, body) {
    const { port, token } = daemonInfo();
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
    return text ? JSON.parse(text) : null;
  }

  async function browserToken() {
    const { code } = await api("POST", "/api/v1/auth/launch-code");
    const { port } = daemonInfo();
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    return (await response.json()).token;
  }

  function gitRepository() {
    const repo = join(home, "repo");
    mkdirSync(repo);
    const git = (...args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Agent Bridge Measurements",
          "-c",
          "user.email=measure@agent-bridge.invalid",
          "-c",
          "init.defaultBranch=main",
          "-c",
          "commit.gpgsign=false",
          "-C",
          repo,
          ...args,
        ],
        { stdio: "pipe" },
      );
    git("init", "--quiet");
    writeFileSync(join(repo, "README.md"), "measurements\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "init");
    return repo;
  }

  function cleanup() {
    spawnSync(bridge, ["stop", "--yes"], { env });
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }

  return { bridge, fixture, home, data, env, cli, daemonInfo, api, browserToken, gitRepository, cleanup };
}
