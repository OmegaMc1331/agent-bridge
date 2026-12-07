#!/usr/bin/env node
// Uses a published Agent Bridge binary as someone updating from v0.4.0 would,
// in a data folder of its own: the upgrade of a database written by v0.4.0,
// an integration token, what it may and may not read, a token limited to one
// project paging events without global sequences, a stream ended by revoking
// the token, the command line and a portable profile.
//
//   node scripts/published-check.mjs path/to/agent-bridge <expected version>

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [binArg, expected] = process.argv.slice(2);
if (!binArg || !expected || !fs.existsSync(binArg)) {
  console.error("usage: node scripts/published-check.mjs path/to/agent-bridge <expected version>");
  process.exit(2);
}
const bin = path.resolve(binArg);

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ab-published-"));
const data = path.join(home, "data");
const port = await new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
const environment = { ...process.env, AGENT_BRIDGE_HOME: data };
delete environment.AGENT_BRIDGE_PORT;

function run(...args) {
  const result = spawnSync(bin, args, { env: environment, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function cli(...args) {
  const result = run(...args);
  assert.equal(result.code, 0, `agent-bridge ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

const json = (...args) => JSON.parse(cli(...args, "--json"));
const base = `http://127.0.0.1:${port}/api/integrations/v1`;

const V1_1 = { "Agent-Bridge-API-Version": "1.1" };

async function get(route, secret, headers = {}) {
  const response = await fetch(`${base}${route}`, {
    headers: { ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...headers },
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

const step = (what) => console.log(`ok  ${what}`);
let started = false;

try {
  assert.equal(execFileSync(bin, ["--version"], { encoding: "utf8" }).trim(), `agent-bridge ${expected}`);
  step(`agent-bridge --version prints ${expected}`);

  fs.mkdirSync(data, { recursive: true });
  fs.copyFileSync(path.join(root, "crates/bridge-storage/tests/fixtures/v0.4.0.db"), path.join(data, "agent-bridge.db"));
  cli("start", "--port", String(port));
  started = true;
  const backups = fs.readdirSync(data).filter((name) => /^agent-bridge\.db\.schema-4\.\d+\.backup$/.test(name));
  assert.equal(backups.length, 1, `backups: ${fs.readdirSync(data).join(", ")}`);
  assert.equal(json("projects", "list").length, 1);
  assert.equal(json("sessions", "list").length, 2);
  const integrations = json("integrations", "list");
  for (const id of ["claude-code", "codex", "opencode"]) {
    assert.ok(integrations.some((item) => item.id === id), `${id} is listed`);
  }
  assert.ok(!integrations.some((item) => item.status === "enabled"), "no adapter is on after the upgrade");
  step("a database written by v0.4.0 is upgraded after a backup, its project and sessions kept, every adapter off");

  const created = json("token", "create", "--name", "published check", "--scope", "sessions:read,events:read");
  const secret = created.secret;
  assert.match(secret, /^abt_[0-9a-f]{16}_[0-9a-f]{64}$/);
  assert.ok(!cli("token", "list", "--json").includes(secret), "the secret is never listed");
  step("a token is created and its secret is shown once");

  const info = await get("/info", secret);
  assert.equal(info.status, 200);
  assert.equal(info.body.api_version, "1.1");
  assert.deepEqual(info.body.api_versions, ["1.0", "1.1"]);
  assert.equal(info.body.product_version, expected);
  const sessions = await get("/sessions", secret);
  assert.equal(sessions.status, 200);
  assert.equal(sessions.body.items.length, 2);
  const projects = await get("/projects", secret);
  assert.equal(projects.status, 403);
  assert.equal(projects.body.error.code, "insufficient_scope");
  assert.equal((await get("/sessions")).status, 401);
  const browser = await get("/sessions", secret, { Origin: "http://example.com" });
  assert.equal(browser.status, 403);
  assert.equal(browser.body.error.code, "browser_requests_refused");
  step("the token reads sessions, is refused projects, and nothing answers without it or from a page");

  const project = json("projects", "list")[0].id;
  const limited = json("token", "create", "--name", "one project", "--scope", "events:read", "--project", project);
  const refused = await get("/events", limited.secret);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "api_version_required");
  const first = await get("/events?limit=1", limited.secret, V1_1);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(!("latest" in first.body) && !("before" in first.body), JSON.stringify(first.body));
  for (const event of first.body.events) assert.ok(!("sequence" in event), "no global sequence");
  if (first.body.before_id) {
    const older = await get(`/events?limit=1&before_id=${first.body.before_id}`, limited.secret, V1_1);
    assert.equal(older.status, 200, JSON.stringify(older.body));
  }
  const numeric = await get("/events?after=0", limited.secret, V1_1);
  assert.equal(numeric.body.error.code, "invalid_cursor");
  const unknown = await get("/events?after_id=00000000-0000-4000-8000-000000000000", limited.secret, V1_1);
  assert.equal(unknown.status, 410);
  assert.equal(unknown.body.error.code, "cursor_unknown");
  cli("token", "revoke", limited.token.id, "--yes");
  step("a token limited to one project needs API 1.1, pages by id and sees no global sequence");

  const controller = new AbortController();
  const stream = await fetch(`${base}/events/stream`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: controller.signal,
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let received = "";
  const until = async (pattern) => {
    const deadline = setTimeout(() => controller.abort(), 15_000);
    try {
      while (!pattern.test(received)) {
        const { value, done } = await reader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
    } finally {
      clearTimeout(deadline);
    }
    return pattern.test(received);
  };
  assert.ok(await until(/^event: ready$/m), `the stream starts with ready: ${received}`);
  assert.equal(run("token", "revoke", created.token.id).code, 5, "revoking asks for confirmation");
  cli("token", "revoke", created.token.id, "--yes");
  assert.ok(await until(/^event: token_revoked$/m), `revoking the token ends the stream: ${received}`);
  assert.equal((await get("/sessions", secret)).status, 401);
  step("revoking the token ends its stream with token_revoked and refuses its next request");

  const page = json("events", "list", "--limit", "5");
  assert.ok(Array.isArray(page.events));
  assert.ok(Array.isArray(json("notifications", "list").items));
  assert.equal(run("sessions", "show", "00000000-0000-4000-8000-000000000000").code, 4);
  step("the command line answers in JSON and exits with 4 for what does not exist");

  const file = path.join(home, "fixture-agent.json");
  cli("profiles", "export", "fixture-agent", "--output", file);
  const exported = fs.readFileSync(file, "utf8");
  const portable = JSON.parse(exported);
  assert.equal(portable.format_version, 1);
  assert.deepEqual(portable.environment, { API_TOKEN: null, FIXTURE_MODE: null }, "names only, no value");
  assert.deepEqual(portable.args, [], "no argument unless picked");
  assert.ok(!exported.includes("synthetic-value-0000") && !exported.includes("migration"), exported);
  assert.equal(run("profiles", "import", file).code, 5, "importing asks for confirmation");
  const imported = json("profiles", "import", file, "--yes");
  assert.equal(imported.verified, false);
  step("a profile is exported with variable names and no value or argument, and imported unreviewed");

  cli("stop");
  started = false;
  assert.equal(run("projects", "list").code, 3);
  assert.ok(fs.existsSync(path.join(data, "agent-bridge.db")));
  step("after stopping, the command line exits with 3 and the database is still there");
} finally {
  if (started) run("stop");
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
