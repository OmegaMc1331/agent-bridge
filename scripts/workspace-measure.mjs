#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    channel: { type: "string" },
    switches: { type: "string", default: "300" },
    "layout-cycles": { type: "string", default: "60" },
    "group-cycles": { type: "string", default: "60" },
    "history-lines": { type: "string", default: "30000" },
    scrollback: { type: "string", default: "2000,5000,10000,25000" },
    "idle-seconds": { type: "string", default: "10" },
    out: { type: "string" },
  },
});

const SWITCHES = Number(options.switches);
const LAYOUT_CYCLES = Number(options["layout-cycles"]);
const GROUP_CYCLES = Number(options["group-cycles"]);
const HISTORY_LINES = Number(options["history-lines"]);
const SCROLLBACK = options.scrollback.split(",").map(Number);
const IDLE_MS = Number(options["idle-seconds"]) * 1000;
const SESSION_COUNTS = [1, 4, 10];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { chromium } = require("@playwright/test");
const suffix = process.platform === "win32" ? ".exe" : "";

function binary(name, override) {
  if (process.env[override]) return resolve(process.env[override]);
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(Boolean);
  for (const profile of ["release", "debug"]) {
    for (const target of targets) {
      const candidate = join(target, profile, `${name}${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`no build of ${name}; set ${override}`);
}

const bridge = binary("agent-bridge", "AGENT_BRIDGE_BIN");
const fixture = binary("bridge-fixture", "BRIDGE_FIXTURE_BIN");
const home = realpathSync.native(mkdtempSync(join(os.tmpdir(), "agent-bridge-workspace-measure-")));
const data = join(home, "data");
const repo = join(home, "measure-repo");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
delete env.AGENT_BRIDGE_LOG;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
const mib = (bytes) => (bytes === null || bytes === undefined ? null : round(bytes / 1024 ** 2));

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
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

function processSample(pid) {
  if (process.platform === "win32") {
    const script = `$p = Get-Process -Id ${pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64) $($p.TotalProcessorTime.TotalMilliseconds)"`;
    const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
    });
    const [rss, privateBytes, cpuMs] = out
      .trim()
      .split(/\s+/)
      .map((value) => Number(value.replace(",", ".")));
    return { rss, privateBytes, cpuMs };
  }
  if (process.platform === "linux") {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const kib = (field) => Number(new RegExp(`${field}:\\s+(\\d+)`).exec(status)?.[1] ?? 0) * 1024;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim()) || 100;
    return { rss: kib("VmRSS"), privateBytes: kib("RssAnon"), cpuMs: ((Number(fields[11]) + Number(fields[12])) * 1000) / hz };
  }
  const out = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" }).trim();
  const [rssKib, time] = out.split(/\s+/);
  const [clock, fraction = "0"] = time.split(".");
  const seconds = clock.split(/[:-]/).map(Number).reduce((total, part) => total * 60 + part, 0);
  return { rss: Number(rssKib) * 1024, privateBytes: null, cpuMs: (seconds + Number(`0.${fraction}`)) * 1000 };
}

function memory(pid) {
  const sample = processSample(pid);
  return { rssMiB: mib(sample.rss), privateMiB: mib(sample.privateBytes) };
}

async function cpuPercent(pid, ms) {
  const before = processSample(pid);
  const started = performance.now();
  await sleep(ms);
  const after = processSample(pid);
  return round(((after.cpuMs - before.cpuMs) / (performance.now() - started)) * 100, 2);
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

function distribution(values) {
  const rounded = values.map((value) => round(value));
  return {
    count: values.length,
    p50: percentile(rounded, 50),
    p95: percentile(rounded, 95),
    max: Math.max(...rounded),
  };
}

function git(args) {
  execFileSync(
    "git",
    ["-c", "user.name=Agent Bridge Tests", "-c", "user.email=tests@agent-bridge.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args],
    { cwd: repo, stdio: "ignore" },
  );
}

function machine() {
  let commit = null;
  try {
    commit = execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    commit = null;
  }
  return {
    os: `${os.type()} ${os.release()}`,
    arch: process.arch,
    cpu: os.cpus()[0]?.model.trim() ?? "unknown",
    cores: os.cpus().length,
    memoryGiB: round(os.totalmem() / 1024 ** 3),
    node: process.version,
    commit,
  };
}

async function snapshotSize(sessionId) {
  const { port } = daemonInfo();
  const { code } = await api("POST", "/api/v1/auth/launch-code");
  const exchange = await fetch(`http://127.0.0.1:${port}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const { token } = await exchange.json();
  return new Promise((done, fail) => {
    const started = performance.now();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, ["agent-bridge.v1", `auth.${token}`]);
    socket.binaryType = "arraybuffer";
    socket.onerror = () => fail(new Error("terminal socket failed"));
    socket.onmessage = (event) => {
      if (typeof event.data === "string") return;
      const frame = new Uint8Array(event.data);
      if (frame[0] !== 2) return;
      const elapsed = performance.now() - started;
      socket.close();
      done({ bytes: frame.length - 13, ms: round(elapsed) });
    };
  });
}

async function createSessions(projectId, profileId, prefix, count, first = 1) {
  const created = [];
  for (let index = first; index < first + count; index++) {
    const session = await api("POST", "/api/v1/sessions", {
      project_id: projectId,
      profile_id: profileId,
      name: `${prefix}-${String(index).padStart(2, "0")}`,
      cols: 120,
      rows: 32,
    });
    created.push(session);
  }
  return created;
}

async function removeSessions(sessions) {
  for (const session of sessions) {
    await api("POST", `/api/v1/sessions/${session.id}/stop`);
  }
  await sleep(500);
  for (const session of sessions) {
    await api("DELETE", `/api/v1/sessions/${session.id}`);
  }
}

async function settle(pid, quietMs = 1500, limitMs = 60_000) {
  const started = performance.now();
  let last = processSample(pid).cpuMs;
  let quietSince = performance.now();
  while (performance.now() - started < limitMs) {
    await sleep(250);
    const cpu = processSample(pid).cpuMs;
    if (cpu - last > 25) quietSince = performance.now();
    last = cpu;
    if (performance.now() - quietSince >= quietMs) return;
  }
}

function visibleWithText(id, marker) {
  const host = document.querySelector(`[data-testid="terminal"][data-session="${id}"]`);
  if (!host || !host.checkVisibility()) return false;
  const rows = host.querySelector(".xterm-rows");
  return !!rows && rows.textContent.includes(marker);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopDaemon() {
  let pid = null;
  try {
    pid = daemonInfo().pid;
  } catch {
    pid = null;
  }
  spawnSync(bridge, ["stop", "--yes"], { env, encoding: "utf8", timeout: 60_000 });
  for (let attempt = 0; attempt < 80 && pid !== null && alive(pid); attempt++) await sleep(250);
  return pid === null || !alive(pid);
}

async function main() {
  const results = { machine: machine(), options: { SWITCHES, LAYOUT_CYCLES, GROUP_CYCLES, HISTORY_LINES } };
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "README.md"), "# measure\n");
  git(["init", "--quiet"]);
  git(["add", "."]);
  git(["commit", "--quiet", "-m", "Initial commit"]);

  const port = await freePort();
  const opened = spawnSync(bridge, ["--no-browser", "--port", String(port)], { env, encoding: "utf8", timeout: 60_000 });
  if (opened.status !== 0) throw new Error(`agent-bridge failed: ${opened.stderr}${opened.stdout}`);
  const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(opened.stdout)?.[1];
  if (!link) throw new Error(`no sign-in link in: ${opened.stdout}`);
  const { pid } = daemonInfo();
  const status = await api("GET", "/api/v1/status");
  results.version = status.version;
  const v1 = status.version.startsWith("0.1.");
  await sleep(2000);
  results.daemonIdle = { ...memory(pid), cpuPercent: await cpuPercent(pid, IDLE_MS) };

  const project = await api("POST", "/api/v1/projects", { path: repo });
  const profile = await api("POST", "/api/v1/agents", {
    name: "History fixture",
    command: fixture,
    args: ["history", "300", "measure"],
    env: {},
  });
  const sessions = [];
  results.daemonWithSessions = {};
  for (const count of SESSION_COUNTS) {
    sessions.push(...(await createSessions(project.id, profile.id, "measure", count - sessions.length, sessions.length + 1)));
    await settle(pid);
    results.daemonWithSessions[count] = memory(pid);
  }

  const browser = await chromium.launch({
    ...(options.channel ? { channel: options.channel } : {}),
    args: ["--disable-webgl", "--disable-webgl2"],
  });
  try {
    results.browser = `${options.channel ?? "chromium"} ${browser.version()}`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(`window.__measureVisible = ${visibleWithText.toString()};`);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const heap = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      const { metrics } = await cdp.send("Performance.getMetrics");
      const value = (name) => metrics.find((metric) => metric.name === name)?.value ?? null;
      return { heapMiB: mib(value("JSHeapUsedSize")), nodes: value("Nodes"), listeners: value("JSEventListeners") };
    };

    const loadStarted = performance.now();
    await page.goto(link);
    await page.getByTestId("session-item").first().waitFor();
    results.firstLoadMs = round(performance.now() - loadStarted);

    const clickSession = (session) =>
      page.evaluate(
        async ({ id, name }) => {
          const isVisible = window.__measureVisible;
          const item = [...document.querySelectorAll('[data-testid="session-item"]')].find(
            (candidate) => candidate.dataset.session === id || (candidate.title ?? "").startsWith(`${name} ·`),
          );
          if (!item) throw new Error(`no sidebar item for ${name}`);
          const started = performance.now();
          item.click();
          while (!isVisible(id, "measure READY")) {
            await new Promise((done) => requestAnimationFrame(done));
            if (performance.now() - started > 15_000) throw new Error(`${name} did not appear`);
          }
          await new Promise((done) => requestAnimationFrame(done));
          return performance.now() - started;
        },
        { id: session.id, name: session.name },
      );

    await clickSession(sessions[0]);
    const renderer = await page.evaluate(() => document.querySelector('[data-testid="terminal"]')?.dataset.renderer ?? "webgl");
    results.renderer = renderer;
    results.frontendAfterLoad = await heap();

    const firstTen = [];
    for (let index = 1; index < sessions.length; index++) firstTen.push(await clickSession(sessions[index]));
    results.firstOpenMs = distribution(firstTen);

    const switches = [];
    for (let index = 0; index < SWITCHES; index++) {
      switches.push(await clickSession(sessions[index % sessions.length]));
    }
    results.switchMs = distribution(switches);
    results.frontendAfterSwitches = await heap();
    results.terminalsInDom = await page.evaluate(() => document.querySelectorAll(".xterm").length);
    const live = await api("GET", "/api/v1/sessions");
    results.attachedSockets = live.reduce((total, session) => total + (session.live?.clients ?? 0), 0);
    results.daemonAfterSwitches = memory(pid);

    const layoutTimes = { split: [], quad: [], single: [] };
    for (let cycle = 0; cycle < LAYOUT_CYCLES; cycle++) {
      for (const layout of ["split", "quad", "single"]) {
        layoutTimes[layout].push(
          await page.evaluate(async (layout) => {
            const label = `${layout[0].toUpperCase()}${layout.slice(1)} layout`;
            const button = document.querySelector(`[aria-label="${label}"]`);
            if (!button) throw new Error(`no ${label} button`);
            const started = performance.now();
            button.click();
            while (document.querySelector('[data-testid="workspace"]')?.dataset.layout !== layout) {
              await new Promise((done) => requestAnimationFrame(done));
              if (performance.now() - started > 10_000) throw new Error(`${label} did not apply`);
            }
            await new Promise((done) => requestAnimationFrame(done));
            await new Promise((done) => requestAnimationFrame(done));
            return performance.now() - started;
          }, layout),
        );
      }
    }
    results.layoutChangeMs = Object.fromEntries(Object.entries(layoutTimes).map(([key, values]) => [key, distribution(values)]));
    results.frontendAfterLayouts = await heap();

    if (!v1 && GROUP_CYCLES > 0) {
      const groupTimes = [];
      for (let cycle = 0; cycle < GROUP_CYCLES; cycle++) {
        groupTimes.push(
          await page.evaluate(async () => {
            const groups = () => document.querySelectorAll('[data-testid="group"]').length;
            const before = groups();
            const split = document.querySelector('[data-testid="group"][data-focused="true"] [aria-label="Split right"]');
            if (!split) throw new Error("no Split right button");
            const started = performance.now();
            split.click();
            while (groups() !== before + 1) await new Promise((done) => requestAnimationFrame(done));
            const close = document.querySelector('[data-testid="group"][data-focused="true"] [aria-label="Close group"]');
            if (!close) throw new Error("no Close group button");
            close.click();
            while (groups() !== before) await new Promise((done) => requestAnimationFrame(done));
            await new Promise((done) => requestAnimationFrame(done));
            return performance.now() - started;
          }),
        );
      }
      results.groupCycleMs = distribution(groupTimes);
      results.frontendAfterGroupCycles = await heap();
    }

    const restores = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      const started = performance.now();
      await page.reload();
      await page.waitForFunction(
        () => {
          const isVisible = window.__measureVisible;
          const hosts = [...document.querySelectorAll('[data-testid="terminal"]')].filter((host) => host.checkVisibility());
          return hosts.length > 0 && hosts.every((host) => isVisible(host.dataset.session, "measure READY"));
        },
        undefined,
        { timeout: 30_000, polling: "raf" },
      );
      restores.push(performance.now() - started);
    }
    results.reloadRestoreMs = distribution(restores);

    results.idleWithBrowser = { daemonCpuPercent: await cpuPercent(pid, IDLE_MS), ...memory(pid) };

    await removeSessions(sessions);
    await settle(pid);
    results.scrollback = [];
    const settings = v1 ? [null] : SCROLLBACK;
    for (const lines of settings) {
      if (lines !== null) await api("PATCH", "/api/v1/preferences", { terminal: { scrollback_lines: lines } });
      const deepProfile = await api("POST", "/api/v1/agents", {
        name: `Deep history ${lines ?? "default"}`,
        command: fixture,
        args: ["history", String(HISTORY_LINES), "deep"],
        env: {},
      });
      const before = memory(pid);
      const deep = await createSessions(project.id, deepProfile.id, `deep-${lines ?? "default"}`, 4);
      await settle(pid, 2000, 120_000);
      const after = memory(pid);
      const snapshot = await snapshotSize(deep[0].id);
      const opened = await page.evaluate(
        async ({ id, name }) => {
          const isVisible = window.__measureVisible;
          const item = [...document.querySelectorAll('[data-testid="session-item"]')].find(
            (candidate) => candidate.dataset.session === id || (candidate.title ?? "").startsWith(`${name} ·`),
          );
          if (!item) throw new Error(`no sidebar item for ${name}`);
          const started = performance.now();
          item.click();
          while (!isVisible(id, "deep READY")) {
            await new Promise((done) => requestAnimationFrame(done));
            if (performance.now() - started > 30_000) throw new Error(`${name} did not appear`);
          }
          return performance.now() - started;
        },
        { id: deep[0].id, name: deep[0].name },
      );
      results.scrollback.push({
        lines: lines ?? "v0.1.0 fixed",
        sessions: deep.length,
        daemonBefore: before,
        daemonAfter: after,
        perSessionMiB: round(((after.privateMiB ?? after.rssMiB) - (before.privateMiB ?? before.rssMiB)) / deep.length),
        snapshotBytes: snapshot.bytes,
        snapshotMs: snapshot.ms,
        openInBrowserMs: round(opened),
        frontend: await heap(),
      });
      await removeSessions(deep);
      await settle(pid);
    }
    results.pageErrors = errors;
  } finally {
    await browser.close();
  }
  return results;
}

let exitCode = 0;
try {
  const results = await main();
  const text = JSON.stringify(results, null, 2);
  if (options.out) writeFileSync(options.out, `${text}
`);
  console.log(text);
} catch (error) {
  console.error(error);
  exitCode = 1;
}
if (await stopDaemon()) {
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
} else {
  console.error(`the daemon did not stop; left ${home} in place`);
  exitCode = 1;
}
process.exit(exitCode);
