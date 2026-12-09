#!/usr/bin/env node
// Response times of the integration API as a side channel (RC-F08 of the v1.0.0-rc.1 audit).
//
//   node scripts/timing-probe.mjs <agent-bridge> <fixture agent> [rounds]
//
// A token limited to project A asks about things it must not see:
// 1. project B, which exists, against a project that does not exist;
// 2. a session of project B against a session that does not exist;
// 3. without a token: a token that exists, with a wrong secret, against one that does not exist;
// 4. its own events, notifications and sessions while project B is quiet, then after project B ran
//    600 agents that failed at once.
// The pairs of 1 to 3 are measured alternately, in random order, on one connection. Nothing is
// delayed on purpose. Prints the medians, the 90th percentiles and the two-sided p value of a
// Mann-Whitney test.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [bridge, fixture, roundsText] = process.argv.slice(2);
if (!bridge || !fixture) {
  console.error("usage: node scripts/timing-probe.mjs <agent-bridge> <fixture agent> [rounds]");
  process.exit(2);
}
const ROUNDS = Number(roundsText ?? 400);
const PACE_MS = 25; // under the 50 reads a second a token may make
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const work = mkdtempSync(join(tmpdir(), "ab-timing-"));
const data = join(work, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data, AGENT_BRIDGE_PORT: "" };
const cli = (...args) => execFileSync(bridge, args, { env, encoding: "utf8" });
const port = await new Promise((done) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});
const base = `http://127.0.0.1:${port}`;

function repository(name) {
  const path = join(work, name);
  mkdirSync(path);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Probe", "-c", "user.email=probe@agent-bridge.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args]);
  git("init", "--quiet");
  writeFileSync(join(path, "README.md"), `${name}\n`);
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  return path;
}

async function call(token, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      "Agent-Bridge-API-Version": "1.1",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text };
}

async function timed(token, path) {
  const start = process.hrtime.bigint();
  const { status, text } = await call(token, "GET", path);
  const micros = Number(process.hrtime.bigint() - start) / 1000;
  return { status, text, micros };
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, median_us: +at(0.5).toFixed(1), p90_us: +at(0.9).toFixed(1) };
}

// Two-sided Mann-Whitney U test, normal approximation with tie correction.
function mannWhitney(a, b) {
  const all = [...a.map((value) => [value, 0]), ...b.map((value) => [value, 1])].sort((x, y) => x[0] - y[0]);
  const ranks = new Array(all.length);
  let tieTerm = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1][0] === all[i][0]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[k] = rank;
    const t = j - i + 1;
    tieTerm += t ** 3 - t;
    i = j + 1;
  }
  const n1 = a.length;
  const n2 = b.length;
  const r1 = all.reduce((sum, [, group], index) => sum + (group === 0 ? ranks[index] : 0), 0);
  const u = r1 - (n1 * (n1 + 1)) / 2;
  const mean = (n1 * n2) / 2;
  const n = n1 + n2;
  const sd = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tieTerm / (n * (n - 1))));
  const z = (u - mean) / sd;
  const p = 2 * (1 - normal(Math.abs(z)));
  return +p.toPrecision(3);
}
function normal(x) {
  // Abramowitz and Stegun 26.2.17
  const t = 1 / (1 + 0.2316419 * x);
  const d = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
  return 1 - d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
}

async function pair(label, token, first, second, tokenSecond = token) {
  const a = [];
  const b = [];
  const answers = new Set();
  for (let round = 0; round < ROUNDS; round++) {
    const order = Math.random() < 0.5 ? [0, 1] : [1, 0];
    for (const which of order) {
      const result = which === 0 ? await timed(token, first) : await timed(tokenSecond, second);
      (which === 0 ? a : b).push(result.micros);
      answers.add(`${which}:${result.status}:${result.text.replace(/"request_id":"[^"]*"/, "")}`);
      await sleep(PACE_MS);
    }
  }
  const byWhich = [0, 1].map((which) =>
    [...answers].filter((answer) => answer.startsWith(`${which}:`)).map((answer) => answer.slice(2)),
  );
  return {
    label,
    first: stats(a),
    second: stats(b),
    difference_us: +(stats(a).median_us - stats(b).median_us).toFixed(1),
    p: mannWhitney(a, b),
    same_answer: byWhich[0].length === 1 && byWhich[1].length === 1 && byWhich[0][0] === byWhich[1][0],
    answers: byWhich,
  };
}

async function sample(token, path) {
  const values = [];
  let status;
  for (let round = 0; round < ROUNDS; round++) {
    const result = await timed(token, path);
    status = result.status;
    values.push(result.micros);
    await sleep(PACE_MS);
  }
  return { values, status };
}

const results = { rounds: ROUNDS, platform: `${process.platform}-${process.arch}`, pairs: [], volume: [] };
cli("start", "--port", String(port));
try {
  const owner = JSON.parse(readFileSync(join(data, "daemon.json"), "utf8")).token;
  const ownerCall = async (method, path, body) => {
    const { status, text } = await call(owner, method, path, body);
    if (status >= 300) throw new Error(`${method} ${path}: ${status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  await ownerCall("POST", "/api/v1/agents", { id: "quick", name: "Quick", command: fixture, args: ["exit", "3"] });
  await ownerCall("POST", "/api/v1/agents", { id: "idle", name: "Idle", command: fixture, args: ["lines"] });
  const a = await ownerCall("POST", "/api/v1/projects", { path: repository("a") });
  const b = await ownerCall("POST", "/api/v1/projects", { path: repository("b") });
  const sessionA = await ownerCall("POST", "/api/v1/sessions", { project_id: a.id, profile_id: "quick", name: "A" });
  const sessionB = await ownerCall("POST", "/api/v1/sessions", { project_id: b.id, profile_id: "quick", name: "B" });
  await sleep(2000);
  const limited = JSON.parse(
    cli("token", "create", "--name", "Probe", "--scope", "projects:read,sessions:read,events:read,notifications:read", "--project", a.id, "--json"),
  );
  const other = JSON.parse(cli("token", "create", "--name", "Other", "--scope", "projects:read", "--json"));
  const T = limited.secret;
  const prefix = "/api/integrations/v1";

  results.pairs.push(await pair("project of B / project that does not exist", T, `${prefix}/projects/${b.id}`, `${prefix}/projects/${randomUUID()}`));
  results.pairs.push(await pair("session of B / session that does not exist", T, `${prefix}/sessions/${sessionB.id}`, `${prefix}/sessions/${randomUUID()}`));
  const otherId = /^abt_([0-9a-f]{16})_/.exec(other.secret)[1];
  const wrong = "0".repeat(64);
  const unknownId = otherId === "0123456789abcdef" ? "fedcba9876543210" : "0123456789abcdef";
  results.pairs.push(
    await pair("token that exists, wrong secret / token that does not exist", `abt_${otherId}_${wrong}`, `${prefix}/info`, `${prefix}/info`, `abt_${unknownId}_${wrong}`),
  );

  const volumePaths = {
    info: `${prefix}/info`,
    events: `${prefix}/events?limit=50`,
    notifications: `${prefix}/notifications?limit=50`,
    sessions: `${prefix}/sessions`,
    own_session: `${prefix}/sessions/${sessionA.id}`,
  };
  const quiet = {};
  for (const [name, path] of Object.entries(volumePaths)) quiet[name] = await sample(T, path);
  for (let index = 0; index < 600; index++) {
    await ownerCall("POST", "/api/v1/sessions", { project_id: b.id, profile_id: "quick", name: `B ${index}` });
  }
  await sleep(5000);
  const busy = {};
  for (const [name, path] of Object.entries(volumePaths)) busy[name] = await sample(T, path);
  for (const name of Object.keys(volumePaths)) {
    results.volume.push({
      request: name,
      status: [quiet[name].status, busy[name].status],
      b_quiet: stats(quiet[name].values),
      b_after_600_runs: stats(busy[name].values),
      ratio: +(stats(busy[name].values).median_us / stats(quiet[name].values).median_us).toFixed(2),
      p: mannWhitney(quiet[name].values, busy[name].values),
    });
  }
  const seen = JSON.parse((await call(T, "GET", `${prefix}/events?limit=500`)).text);
  results.limited_token_sees_only_a = seen.events.every((event) => event.project_id === a.id);
} finally {
  cli("stop");
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
console.log(JSON.stringify(results, null, 2));
