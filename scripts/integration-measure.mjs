#!/usr/bin/env node
// Measures what the integration API costs: reads through tokens against the
// same reads through the internal API, 20 clients reading at once, event
// subscriptions, revocation, adapter events and duplicates, and the hook
// command. With a binary that has no integration API (v0.4.0), only the
// internal reads and the daemon's memory are measured, for comparison.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createHarness, distribution, machine, mib, now, processSample, round, sleep } from "./harness.mjs";

const { values: options } = parseArgs({
  options: {
    sessions: { type: "string", default: "10" },
    samples: { type: "string", default: "200" },
    clients: { type: "string", default: "20" },
    "load-seconds": { type: "string", default: "10" },
    subscriptions: { type: "string", default: "100" },
    out: { type: "string" },
  },
});
const SESSIONS = Number(options.sessions);
const SAMPLES = Number(options.samples);
const CLIENTS = Number(options.clients);
const LOAD_MS = Number(options["load-seconds"]) * 1000;
const SUBSCRIPTIONS = Number(options.subscriptions);
const SCOPES = [
  "projects:read",
  "repositories:read",
  "worktrees:read",
  "sessions:read",
  "executions:read",
  "metrics:read",
  "events:read",
  "notifications:read",
];

const harness = createHarness("agent-bridge-integration-measure-");
const { bridge, fixture, home, cli, daemonInfo, api, browserToken, gitRepository, cleanup } = harness;

async function get(token, path) {
  const { port } = daemonInfo();
  const started = now();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  await response.arrayBuffer();
  return { status: response.status, ms: now() - started, retryAfter: Number(response.headers.get("retry-after") ?? 1) };
}

// Sequential reads paced under the per-token rate, so that no answer is a 429.
async function paced(token, path, count = SAMPLES, perSecond = 40) {
  const times = [];
  for (let index = 0; index < count; index++) {
    const started = now();
    const answer = await get(token, path);
    if (answer.status !== 200) throw new Error(`GET ${path} answered ${answer.status}`);
    times.push(answer.ms);
    await sleep(Math.max(0, 1000 / perSecond - (now() - started)));
  }
  return roundAll(distribution(times));
}

function roundAll(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === "number" ? round(value, 2) : value]));
}

async function token(name, scopes = SCOPES, resources = { kind: "all" }) {
  const created = await api("POST", "/api/v1/integration-tokens", { name, scopes, resources, expires_in_days: 1 });
  return { id: created.token.id, secret: created.secret };
}

// Opens the event stream and resolves `ready` once Agent Bridge says so;
// `revoked` resolves with the time the stream said the token was revoked.
function subscribe(secret) {
  const controller = new AbortController();
  let markReady;
  let markRevoked;
  const ready = new Promise((resolve) => (markReady = resolve));
  const revoked = new Promise((resolve) => (markRevoked = resolve));
  const done = (async () => {
    const { port } = daemonInfo();
    const response = await fetch(`http://127.0.0.1:${port}/api/integrations/v1/events/stream`, {
      headers: { Authorization: `Bearer ${secret}`, Accept: "text/event-stream" },
      signal: controller.signal,
    });
    if (response.status !== 200) throw new Error(`a subscription answered ${response.status}`);
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of response.body) {
      text += decoder.decode(chunk, { stream: true });
      if (text.includes("event: ready")) markReady(now());
      if (text.includes("event: token_revoked")) {
        markRevoked(now());
        return;
      }
      if (text.length > 65536) text = text.slice(-4096);
    }
  })().catch((error) => {
    if (error.name !== "AbortError") throw error;
  });
  return { ready, revoked, done, close: () => controller.abort() };
}

// Runs in a session with an adapter turned on: sends adapter events and their
// duplicates, and runs the hook command, timing each. It writes timings only,
// never the credential it was given.
const PROBE = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
const [out, bridge, count] = process.argv.slice(2);
const env = process.env;
let sequence = Date.now() * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function send(eventId, type) {
  sequence += 1;
  const started = performance.now();
  const response = await fetch(env.AGENT_BRIDGE_URL + "/api/integrations/v1/agent-events", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.AGENT_BRIDGE_ADAPTER_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({
      protocol_version: "1.0", event_id: eventId, source: env.AGENT_BRIDGE_ADAPTER,
      session_id: env.AGENT_BRIDGE_SESSION_ID, execution_id: env.AGENT_BRIDGE_EXECUTION_ID,
      event_type: type, occurred_at: Date.now(), sequence, payload: {},
    }),
  });
  const receipt = await response.json().catch(() => ({}));
  return { ms: performance.now() - started, status: response.status, receipt: receipt.status ?? receipt.error?.code };
}
function hook(extra) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(bridge, ["adapter", "hook", "claude-code"], { env: { ...env, ...extra }, stdio: ["pipe", "ignore", "ignore"] });
    child.on("exit", (code) => resolve({ ms: performance.now() - started, code }));
    child.stdin.end(JSON.stringify({ hook_event_name: "Stop" }));
  });
}
const results = { accepted: [], duplicates: [], statuses: {}, hookRefused: [], hookStopped: [], hookSilent: [] };
const count_ = (status) => (results.statuses[status] = (results.statuses[status] ?? 0) + 1);
const ids = [];
for (let index = 0; index < Number(count); index++) {
  const id = crypto.randomUUID();
  ids.push(id);
  const started = Date.now();
  const answer = await send(id, index % 2 === 0 ? "turn_started" : "turn_completed");
  count_(answer.receipt);
  if (answer.status === 202 || answer.status === 200) results.accepted.push(answer.ms);
  await sleep(Math.max(0, 62 - (Date.now() - started)));
}
for (const id of ids.slice(0, Math.floor(ids.length / 2))) {
  const started = Date.now();
  const answer = await send(id, "turn_completed");
  count_("again:" + answer.receipt);
  results.duplicates.push(answer.ms);
  await sleep(Math.max(0, 62 - (Date.now() - started)));
}
// The hook as Claude Code runs it, with this run's credential but another
// adapter's name: a full request to Agent Bridge, which refuses it.
for (let index = 0; index < 20; index++) {
  results.hookRefused.push(await hook({ AGENT_BRIDGE_ADAPTER: "claude-code" }));
  await sleep(70);
}
// Nothing listening at the address.
const closed = await new Promise((resolve) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
for (let index = 0; index < 10; index++) {
  results.hookStopped.push(await hook({ AGENT_BRIDGE_ADAPTER: "claude-code", AGENT_BRIDGE_URL: "http://127.0.0.1:" + closed }));
}
// A listener that never answers.
const silent = createServer(() => {});
await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
for (let index = 0; index < 3; index++) {
  results.hookSilent.push(await hook({ AGENT_BRIDGE_ADAPTER: "claude-code", AGENT_BRIDGE_URL: "http://127.0.0.1:" + silent.address().port }));
}
silent.close();
writeFileSync(out, JSON.stringify(results));
console.log("PROBE DONE");
`;

async function adapterProbe(project) {
  const dir = join(home, "probe");
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      manifest_version: 1,
      id: "measure-adapter",
      name: "Measurement adapter",
      version: "1.0.0",
      type: "adapter",
      agent: "Measurement agent",
      protocol_version: "1.0",
      description: "Sends adapter events to measure what they cost.",
      permissions: ["agent-events:write"],
      capabilities: ["turn_started", "turn_completed"],
    }),
  );
  cli(["integrations", "add", manifest, "--json"]);
  cli(["integrations", "enable", "measure-adapter", "--yes", "--json"]);
  const script = join(dir, "probe.mjs");
  writeFileSync(script, PROBE);
  const out = join(dir, "results.json");
  await api("POST", "/api/v1/agents", {
    id: "measure-probe",
    name: "Measurement probe",
    command: process.execPath,
    args: [script, out, bridge, "200"],
    adapter: "measure-adapter",
  });
  const session = await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "measure-probe", cols: 120, rows: 32 });
  const limit = now() + 180_000;
  while (!existsSync(out)) {
    if (now() > limit) throw new Error("the probe wrote no results");
    await sleep(250);
  }
  await sleep(200);
  const raw = JSON.parse(readFileSync(out, "utf8"));
  await api("POST", `/api/v1/sessions/${session.id}/stop`).catch(() => undefined);
  const times = (list) => roundAll(distribution(list.map((item) => (typeof item === "number" ? item : item.ms))));
  return {
    acceptedMs: times(raw.accepted),
    duplicateMs: times(raw.duplicates),
    receipts: raw.statuses,
    hookWithAnswerMs: times(raw.hookRefused),
    hookNothingListeningMs: times(raw.hookStopped),
    hookSilentListenerMs: times(raw.hookSilent),
    hookExitCodes: [...new Set([...raw.hookRefused, ...raw.hookStopped, ...raw.hookSilent].map((item) => item.code))],
  };
}

async function load(project, tokens) {
  const daemonPid = daemonInfo().pid;
  const before = processSample(daemonPid);
  const times = [];
  let refused = 0;
  let failed = 0;
  const deadline = now() + LOAD_MS;
  const paths = ["/api/integrations/v1/sessions", "/api/integrations/v1/events?limit=100", "/api/integrations/v1/projects", `/api/integrations/v1/projects/${project.id}`];
  await Promise.all(
    tokens.map(async ({ secret }, client) => {
      for (let turn = 0; now() < deadline; turn++) {
        const answer = await get(secret, paths[(turn + client) % paths.length]).catch(() => null);
        if (answer === null) failed += 1;
        else if (answer.status === 429) {
          refused += 1;
          await sleep(answer.retryAfter * 1000);
        } else if (answer.status === 200) times.push(answer.ms);
        else failed += 1;
      }
    }),
  );
  const after = processSample(daemonPid);
  const seconds = LOAD_MS / 1000;
  return {
    clients: tokens.length,
    seconds,
    answered: times.length,
    perSecond: round(times.length / seconds),
    refused,
    failed,
    latencyMs: roundAll(distribution(times)),
    daemonCpuPercent: round(((after.cpuMs - before.cpuMs) / (LOAD_MS)) * 100),
    daemonRssMiB: mib(after.rss),
  };
}

async function subscriptions() {
  const daemonPid = daemonInfo().pid;
  const tokens = [];
  for (let index = 0; index < Math.ceil(SUBSCRIPTIONS / 10); index++) tokens.push(await token(`Subscriber ${index}`, ["events:read"]));
  await sleep(500);
  const before = processSample(daemonPid).rss;
  const opened = [];
  for (let index = 0; index < SUBSCRIPTIONS; index++) opened.push(subscribe(tokens[index % tokens.length].secret));
  await Promise.all(opened.map((stream) => stream.ready));
  await sleep(1000);
  const during = processSample(daemonPid).rss;
  const status = await api("GET", "/api/v1/status");
  for (const stream of opened) stream.close();
  await sleep(2000);
  const after = processSample(daemonPid).rss;
  // Revocation: ten streams, each on its own token, revoked at once.
  const revocable = [];
  for (let index = 0; index < 10; index++) {
    const own = await token(`Revoked ${index}`, ["events:read"]);
    revocable.push({ own, stream: subscribe(own.secret) });
  }
  await Promise.all(revocable.map(({ stream }) => stream.ready));
  const revokedIn = await Promise.all(
    revocable.map(async ({ own, stream }) => {
      const started = now();
      await api("POST", `/api/v1/integration-tokens/${own.id}/revoke`);
      const at = await Promise.race([stream.revoked, sleep(10_000).then(() => null)]);
      return at === null ? null : at - started;
    }),
  );
  return {
    count: SUBSCRIPTIONS,
    reportedOpen: status.integrations?.subscriptions ?? null,
    rssBeforeMiB: mib(before),
    rssOpenMiB: mib(during),
    rssClosedMiB: mib(after),
    kibPerSubscription: round((during - before) / 1024 / SUBSCRIPTIONS),
    revocationMs: revokedIn.includes(null) ? { missed: revokedIn.filter((value) => value === null).length } : roundAll(distribution(revokedIn)),
  };
}

async function main() {
  const version = cli(["--version"]).trim();
  cli(["start"]);
  const daemonPid = daemonInfo().pid;
  const results = { version, machine: machine(), sessions: SESSIONS };
  const browser = await browserToken();
  const project = await api("POST", "/api/v1/projects", { path: gitRepository() });
  await api("POST", "/api/v1/agents", { id: "echo", name: "Echo", command: fixture, args: ["lines"] });
  for (let index = 0; index < SESSIONS; index++) {
    await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "echo", cols: 120, rows: 32 });
  }
  await sleep(2000);
  results.idleRssMiB = mib(processSample(daemonPid).rss);
  results.internalReadMs = {
    sessions: await paced(browser, "/api/v1/sessions"),
  };
  const info = await get(browser, "/api/integrations/v1/info");
  results.integrationApi = info.status !== 404;
  if (!results.integrationApi) return results;

  const all = await token("Measurement");
  const limited = await token("Measurement, one project", SCOPES, { kind: "projects", ids: [project.id] });
  const owner = daemonInfo().token;
  results.integrationReadMs = {
    info: await paced(all.secret, "/api/integrations/v1/info"),
    sessionsWithToken: await paced(all.secret, "/api/integrations/v1/sessions"),
    sessionsWithProjectToken: await paced(limited.secret, "/api/integrations/v1/sessions"),
    sessionsWithOwnerToken: await paced(owner, "/api/integrations/v1/sessions"),
    eventsPage: await paced(all.secret, "/api/integrations/v1/events?limit=100"),
  };
  const clients = [];
  for (let index = 0; index < CLIENTS; index++) clients.push(await token(`Client ${index}`));
  results.load = await load(project, clients);
  results.subscriptions = await subscriptions();
  results.adapter = await adapterProbe(project);
  results.finalRssMiB = mib(processSample(daemonPid).rss);
  return results;
}

function report(results) {
  const d = (value) => (value ? `p50 ${value.p50} ms, p95 ${value.p95} ms, p99 ${value.p99} ms` : "-");
  const lines = [
    `Agent Bridge ${results.version} on ${results.machine.os} (${results.machine.arch}), ${results.machine.cores} threads`,
    `idle with ${results.sessions} sessions         ${results.idleRssMiB} MiB RSS`,
    `internal /api/v1/sessions          ${d(results.internalReadMs.sessions)}`,
  ];
  if (results.integrationApi) {
    const r = results.integrationReadMs;
    lines.push(
      `/info with a token                 ${d(r.info)}`,
      `/sessions with a token             ${d(r.sessionsWithToken)}`,
      `/sessions, one-project token       ${d(r.sessionsWithProjectToken)}`,
      `/sessions with the owner token     ${d(r.sessionsWithOwnerToken)}`,
      `/events?limit=100                  ${d(r.eventsPage)}`,
      `${results.load.clients} clients for ${results.load.seconds} s           ${results.load.perSecond} answers/s, ${results.load.refused} refused (429), ${results.load.failed} failed, ${d(results.load.latencyMs)}; daemon ${results.load.daemonCpuPercent}% CPU, ${results.load.daemonRssMiB} MiB`,
      `${results.subscriptions.count} subscriptions               ${results.subscriptions.rssBeforeMiB} -> ${results.subscriptions.rssOpenMiB} MiB (${results.subscriptions.kibPerSubscription} KiB each), ${results.subscriptions.rssClosedMiB} MiB once closed`,
      `revocation to token_revoked        ${d(results.subscriptions.revocationMs)}`,
      `adapter event accepted             ${d(results.adapter.acceptedMs)}`,
      `duplicate adapter event            ${d(results.adapter.duplicateMs)} ${JSON.stringify(results.adapter.receipts)}`,
      `hook, request answered             ${d(results.adapter.hookWithAnswerMs)}`,
      `hook, nothing listening            ${d(results.adapter.hookNothingListeningMs)}`,
      `hook, listener never answers       ${d(results.adapter.hookSilentListenerMs)}; exit codes ${results.adapter.hookExitCodes.join(", ")}`,
      `daemon at the end                  ${results.finalRssMiB} MiB RSS`,
    );
  }
  return lines.join("\n");
}

try {
  const results = await main();
  console.log(report(results));
  if (options.out) writeFileSync(options.out, `${JSON.stringify(results, null, 2)}\n`);
} finally {
  cleanup();
}
