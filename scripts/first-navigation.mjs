#!/usr/bin/env node
// FQ2-Q04: the first load of the page, alone and many times, to find where it stops when it never
// loads (seen in WebKit on the macOS Intel runner, about once in a hundred N-07 repetitions, with
// rc.2 and rc.3). Each navigation is timed from the browser's start to the document's request and
// answer, the load event and the interface signed in; with --capture, the loopback packets' headers
// (tcpdump, no payload) say for each connection when the request went out and when the answer came
// back. A navigation not loaded within the timeout fails and is not tried again; at 20 seconds the
// connections, their queues, the processes on the port and the daemon's own answer are recorded.
//
// Modes, each against a daemon of the binary under test unless said otherwise:
//   cold         a new daemon, a new browser, the sign-in link (as the N-07 scenarios start)
//   warm-daemon  the same daemon, a new browser each time
//   new-context  the same browser, a new context each time
//   new-page     the same context, a new page each time
//   ipv4         a new browser, the sign-in link at 127.0.0.1 instead of localhost
//   minimal      a new browser, the daemon's health check: no script, no sign-in
//   independent  a new browser, a page of a small HTTP server of this test, not Agent Bridge
//
//   AGENT_BRIDGE_BIN=<agent-bridge> BRIDGE_FIXTURE_BIN=<bridge-fixture> node scripts/first-navigation.mjs \
//     --engine webkit|chromium|firefox|safari --modes cold:300,warm-daemon:150 [--capture tcp.txt] --out out.json
//
// No token, launch code or URL fragment is recorded: the link's fragment is replaced, and packets are
// recorded without their content.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { parseArgs } from "node:util";

import { alive, createHarness, distribution, machine, now, root, round, sleep } from "./harness.mjs";

const { values: options } = parseArgs({
  options: {
    engine: { type: "string", default: "webkit" },
    modes: { type: "string", default: "cold:10" },
    timeout: { type: "string", default: "60" },
    capture: { type: "string" },
    driver: { type: "string", default: "http://127.0.0.1:4444" },
    out: { type: "string" },
  },
});
const ENGINE = options.engine;
const TIMEOUT_MS = Number(options.timeout) * 1000;
const DIAGNOSE_AFTER_MS = 20_000;
const MODES = ["cold", "warm-daemon", "new-context", "new-page", "ipv4", "minimal", "independent"];
const plan = options.modes.split(",").map((entry) => {
  const [mode, count] = entry.split(":");
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  if (ENGINE === "safari" && !["cold", "warm-daemon", "ipv4", "minimal", "independent"].includes(mode)) throw new Error(`${mode} needs Playwright`);
  return { mode, count: Number(count) };
});

const require = createRequire(join(root, "web", "package.json"));
const playwright = ENGINE === "safari" ? null : require("@playwright/test");
const harness = createHarness("agent-bridge-navigation-");
const { bridge, cli, daemonInfo, cleanup } = harness;

const results = {
  machine: machine(),
  engine: ENGINE,
  browserVersion: null,
  binary: { version: execFileSync(bridge, ["--version"], { encoding: "utf8" }).trim() },
  timeoutMs: TIMEOUT_MS,
  navigations: [],
  errors: [],
};
const failure = (what, error) => {
  if (results.errors.length < 100) results.errors.push({ what, detail: String(error?.stack ?? error).slice(0, 400) });
};

const eventLoop = monitorEventLoopDelay({ resolution: 10 });
eventLoop.enable();

// --- The daemon -------------------------------------------------------------------------------

let daemonStarts = 0;
function startDaemon() {
  const began = now();
  cli(["start"]);
  daemonStarts++;
  return round(now() - began);
}

async function stopDaemon() {
  const { pid } = daemonInfo();
  cli(["stop", "--yes"]);
  while (alive(pid)) await sleep(20);
}

// A single-use sign-in link, from the command line as a person would get it.
function signInLink(host) {
  const printed = cli(["--no-browser"]);
  const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(printed)?.[1];
  if (!link) throw new Error("no sign-in link printed");
  return host === "localhost" ? link : link.replace("localhost", host);
}

// --- A small HTTP server that is not Agent Bridge ----------------------------------------------

const SERVER = `
const http = require("node:http");
const page = '<!doctype html><title>first</title><p data-testid="welcome">ok</p>';
const handle = (request, response) => {
  process.stdout.write(JSON.stringify({ at: Date.now(), path: request.url }) + "\\n");
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  response.end(page);
};
const port = Number(process.argv[1]);
http.createServer(handle).listen(port, "127.0.0.1");
http.createServer(handle).listen(port, "::1");
`;
let independent = null;
async function startIndependent() {
  const port = 7531;
  const child = spawn(process.execPath, ["-e", SERVER, String(port)], { stdio: ["ignore", "pipe", "inherit"] });
  const arrivals = [];
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      arrivals.push(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
    }
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await fetch(`http://127.0.0.1:${port}/ready`);
      break;
    } catch {
      await sleep(50);
    }
  }
  independent = { child, port, arrivals };
}

// --- Loopback packets -------------------------------------------------------------------------

// tcpdump -tt -nn -l on the loopback interface, read as it grows: one line per packet, headers only.
const PACKET = /^(\d+\.\d+) IP6? (\S+)\.(\d+) > (\S+)\.(\d+): Flags \[([^\]]*)\].*?length (\d+)/;
let captureOffset = 0;
let pending = "";
const packets = [];
function readCapture() {
  if (!options.capture || !existsSync(options.capture)) return;
  const size = statSync(options.capture).size;
  if (size <= captureOffset) return;
  const file = openSync(options.capture, "r");
  const chunk = Buffer.alloc(size - captureOffset);
  readSync(file, chunk, 0, chunk.length, captureOffset);
  closeSync(file);
  captureOffset = size;
  const lines = (pending + chunk.toString("utf8")).split("\n");
  pending = lines.pop();
  for (const line of lines) {
    const match = PACKET.exec(line);
    if (match) packets.push({ at: Number(match[1]) * 1000, from: Number(match[3]), to: Number(match[5]), flags: match[6], length: Number(match[7]), family: line.includes(" IP6 ") ? 6 : 4 });
  }
}

// Each connection to the port opened during a navigation: when it was opened, when the browser sent
// its first bytes, when the server answered, how many bytes each way, how it ended. Times are in
// milliseconds from the navigation's start.
function connections(port, fromWall, toWall) {
  readCapture();
  const flows = new Map();
  for (const packet of packets) {
    if (packet.at < fromWall - 50 || packet.at > toWall + 50) continue;
    const toServer = packet.to === port;
    if (!toServer && packet.from !== port) continue;
    const client = toServer ? packet.from : packet.to;
    let flow = flows.get(client);
    if (!flow) {
      flow = { client, family: packet.family, openedMs: null, requestMs: null, requestBytes: 0, answerMs: null, answerBytes: 0, closedMs: null, reset: false };
      flows.set(client, flow);
    }
    const at = round(packet.at - fromWall);
    if (toServer && packet.flags === "S") flow.openedMs = at;
    if (toServer && packet.length > 0) {
      flow.requestMs ??= at;
      flow.requestBytes += packet.length;
    }
    if (!toServer && packet.length > 0) {
      flow.answerMs ??= at;
      flow.answerBytes += packet.length;
    }
    if (packet.flags.includes("F")) flow.closedMs ??= at;
    if (packet.flags.includes("R")) flow.reset = true;
  }
  // Packets older than a minute are no longer needed.
  const keep = packets.findIndex((packet) => packet.at > toWall - 60_000);
  if (keep > 0) packets.splice(0, keep);
  return [...flows.values()].filter((flow) => flow.openedMs !== null);
}

// --- What the machine shows when a load is slow -------------------------------------------------

function run(command, args, keep) {
  try {
    const out = execFileSync(command, args, { encoding: "utf8", timeout: 10_000 });
    return out.split("\n").filter((line, index) => index < 2 || keep(line)).join("\n").slice(0, 4000);
  } catch (error) {
    return String(error).slice(0, 400);
  }
}

async function diagnose(port, path) {
  const onPort = (line) => line.includes(`.${port}`) || line.includes(`:${port}`);
  const record = {
    queued: run("netstat", ["-an", "-p", "tcp"], onPort),
    bytes: process.platform === "darwin" ? run("nettop", ["-m", "tcp", "-L", "1", "-x", "-n", "-J", "bytes_in,bytes_out"], onPort) : null,
    sockets: run("lsof", ["-nP", `-iTCP:${port}`], onPort),
    processes: run("ps", ["-axo", "pid,ppid,stat,etime,%cpu,rss,comm"], (line) => /WebKit|Playwright|pw_run|Safari|firefox|Chrom|agent-bridge/i.test(line)),
    answers: [],
  };
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    const began = now();
    try {
      const response = await fetch(`http://${host}:${port}${path}`, { signal: AbortSignal.timeout(5_000) });
      await response.arrayBuffer();
      record.answers.push(`${host}: ${response.status} after ${round(now() - began)} ms`);
    } catch (error) {
      record.answers.push(`${host}: ${error?.cause?.code ?? error.name} after ${round(now() - began)} ms`);
    }
  }
  return record;
}

// --- Navigations ------------------------------------------------------------------------------

function target(mode, index) {
  if (mode === "independent") return { url: `http://localhost:${independent.port}/?n=${index}`, port: independent.port, path: "/", app: false };
  const { port } = daemonInfo();
  if (mode === "minimal") return { url: `http://localhost:${port}/api/v1/health`, port, path: "/api/v1/health", app: false };
  return { url: signInLink(mode === "ipv4" ? "127.0.0.1" : "localhost"), port, path: "/", app: true };
}

const launch = () => playwright[ENGINE].launch();
const contextOptions = () => ({ ...(ENGINE === "webkit" ? playwright.devices["Desktop Safari"] : ENGINE === "firefox" ? playwright.devices["Desktop Firefox"] : playwright.devices["Desktop Chrome"]), viewport: { width: 1440, height: 900 } });
let shared = { browser: null, context: null };

async function playwrightNavigation(record, mode, goal, began) {
  const stamp = () => round(now() - began);
  const fresh = !["new-context", "new-page"].includes(mode);
  let browser = shared.browser;
  if (fresh || !browser) {
    browser = await launch();
    record.launchMs = stamp();
    results.browserVersion ??= browser.version();
    if (fresh) browser.on("disconnected", () => (record.browserDisconnectedMs ??= stamp()));
    else shared.browser = browser;
  }
  let context = mode === "new-page" ? shared.context : null;
  if (!context) {
    context = await browser.newContext(contextOptions());
    if (mode === "new-page") shared.context = context;
  }
  const page = await context.newPage();
  record.pageMs = stamp();
  const document = (record.document = {});
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) document.requestMs ??= stamp();
    if (request.url().endsWith("/api/v1/auth/exchange")) record.exchangeSentMs ??= stamp();
  });
  page.on("response", (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
      document.answerMs ??= stamp();
      document.status ??= response.status();
    }
    if (response.url().endsWith("/api/v1/auth/exchange")) record.exchange ??= { ms: stamp(), status: response.status() };
  });
  page.on("requestfailed", (request) => {
    if (request.isNavigationRequest()) document.failed ??= request.failure()?.errorText ?? "failed";
  });
  page.on("domcontentloaded", () => (record.domContentLoadedMs ??= stamp()));
  page.on("load", () => (record.loadMs ??= stamp()));
  try {
    await page.goto(goal.url, { waitUntil: "load", timeout: TIMEOUT_MS });
    record.navigateMs = stamp();
    if (goal.app) {
      await page.getByTestId("welcome").waitFor({ state: "visible", timeout: Math.max(1000, TIMEOUT_MS - (now() - began)) });
      record.readyMs = stamp();
    }
    record.timing = await page.evaluate(() => {
      const [entry] = performance.getEntriesByType("navigation");
      const at = (value) => Math.round(value * 10) / 10;
      return entry ? { requestStart: at(entry.requestStart), responseStart: at(entry.responseStart), responseEnd: at(entry.responseEnd), domContentLoaded: at(entry.domContentLoadedEventEnd), load: at(entry.loadEventEnd) } : null;
    });
  } finally {
    const closing = now();
    try {
      await page.close();
      if (mode !== "new-page") await context.close();
      if (fresh) await browser.close();
    } catch (error) {
      record.closeError = String(error).slice(0, 200);
    }
    record.closeMs = round(now() - closing);
  }
}

async function webdriver(method, path, body) {
  const response = await fetch(`${options.driver}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS + 30_000),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`webdriver ${method} ${path}: ${response.status} ${JSON.stringify(json.value).slice(0, 200)}`);
  return json.value;
}

async function safariNavigation(record, mode, goal, began) {
  const stamp = () => round(now() - began);
  const created = await webdriver("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari", timeouts: { pageLoad: TIMEOUT_MS } } } });
  record.launchMs = stamp();
  results.browserVersion ??= created.capabilities?.browserVersion ?? null;
  const session = `/session/${created.sessionId}`;
  try {
    await webdriver("POST", `${session}/url`, { url: goal.url });
    record.navigateMs = stamp();
    if (goal.app) {
      while (now() - began < TIMEOUT_MS) {
        const shown = await webdriver("POST", `${session}/execute/sync`, { script: "const element = document.querySelector('[data-testid=\"welcome\"]'); return !!element && element.getClientRects().length > 0;", args: [] });
        if (shown) {
          record.readyMs = stamp();
          break;
        }
        await sleep(100);
      }
      if (record.readyMs === undefined) throw new Error("the interface did not sign in");
    }
    record.timing = await webdriver("POST", `${session}/execute/sync`, {
      script: "const [entry] = performance.getEntriesByType('navigation'); const at = (value) => Math.round(value * 10) / 10; return entry ? { requestStart: at(entry.requestStart), responseStart: at(entry.responseStart), responseEnd: at(entry.responseEnd), domContentLoaded: at(entry.domContentLoadedEventEnd), load: at(entry.loadEventEnd) } : null;",
      args: [],
    });
  } finally {
    const closing = now();
    await webdriver("DELETE", session).catch((error) => (record.closeError = String(error).slice(0, 200)));
    record.closeMs = round(now() - closing);
  }
}

async function navigate(index, mode) {
  const record = { i: index, mode };
  if (mode === "cold") {
    await stopDaemon();
    record.daemonStartMs = startDaemon();
  }
  const goal = target(mode, index);
  const began = now();
  const beganWall = Date.now();
  eventLoop.reset();
  let diagnosis = null;
  const slow = setTimeout(() => {
    diagnosis = diagnose(goal.port, goal.path);
  }, DIAGNOSE_AFTER_MS);
  try {
    await (ENGINE === "safari" ? safariNavigation : playwrightNavigation)(record, mode, goal, began);
    record.ok = true;
  } catch (error) {
    record.ok = false;
    record.error = String(error?.message ?? error).split("\n")[0].replace(/#launch=[0-9a-f]+/g, "#launch=…").slice(0, 300);
  } finally {
    clearTimeout(slow);
  }
  record.totalMs = round(now() - began);
  record.harnessEventLoopMaxMs = round(eventLoop.max / 1e6);
  if (diagnosis) record.diagnosis = await diagnosis;
  if (options.capture) {
    await sleep(200);
    const flows = connections(goal.port, beganWall, Date.now());
    record.connections = record.ok ? flows.slice(0, 12) : flows;
  }
  if (mode === "independent") record.serverArrivals = independent.arrivals.filter((arrival) => arrival.path === `/?n=${index}`).map((arrival) => round(arrival.at - beganWall));
  results.navigations.push(record);
  if (!record.ok) console.log(`navigation ${index} (${mode}) failed: ${record.error}`);
}

async function main() {
  startDaemon();
  if (plan.some(({ mode }) => mode === "independent")) await startIndependent();
  let index = 0;
  for (const { mode, count } of plan) {
    for (let done = 0; done < count; done++) {
      try {
        await navigate(index++, mode);
      } catch (error) {
        failure(`${mode} ${index - 1}`, error);
      }
      if (done % 50 === 49) console.log(`${mode}: ${done + 1} of ${count}`);
    }
    await shared.context?.close().catch(() => {});
    await shared.browser?.close().catch(() => {});
    shared = { browser: null, context: null };
  }
}

try {
  await main();
} catch (error) {
  results.crashed = String(error?.stack ?? error);
} finally {
  independent?.child.kill();
  try {
    cleanup();
  } catch (error) {
    failure("cleanup", error);
  }
}

results.daemonStarts = daemonStarts;
results.modes = Object.fromEntries(
  plan.map(({ mode }) => {
    const done = results.navigations.filter((record) => record.mode === mode);
    const summary = (name) => {
      const values = done.map((record) => record[name]).filter((value) => typeof value === "number");
      return values.length ? Object.fromEntries(Object.entries(distribution(values)).map(([key, value]) => [key, round(value)])) : null;
    };
    return [mode, { navigations: done.length, failed: done.filter((record) => !record.ok).length, launchMs: summary("launchMs"), navigateMs: summary("navigateMs"), readyMs: summary("readyMs"), totalMs: summary("totalMs") }];
  }),
);
results.failed = results.navigations.filter((record) => !record.ok).length;
results.passed = !results.crashed && results.failed === 0 && results.errors.length === 0;
if (options.out) {
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(results, null, 2)}\n`);
}
console.log(`first navigation ${ENGINE} ${results.passed ? "PASS" : "FAIL"} ${results.binary.version} browser ${results.browserVersion} platform=${results.machine.platform}-${results.machine.arch}`);
console.log(`modes ${JSON.stringify(results.modes)}`);
if (results.errors.length) console.log(`errors ${JSON.stringify(results.errors.slice(0, 5))}`);
if (results.crashed) console.log(`crashed ${results.crashed}`);
process.exit(results.passed ? 0 : 1);
