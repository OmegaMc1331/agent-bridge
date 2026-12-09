#!/usr/bin/env node
// Writes a database with a published Agent Bridge binary, for the migration tests (§26 of the
// v1.0.0-rc.1 qualification): a project and its repository, a working tree, two sessions with their
// saved screens and runs (one exited with code 3), custom and imported profiles, supervision events,
// notifications, a custom rule, changed preferences, a saved layout, integration tokens (one
// revoked), an external integration turned on and the Claude Code adapter turned on.
//
//   node scripts/make-db-fixture.mjs <agent-bridge binary> <fixture agent binary> <empty work folder> <output .db>
//
// Paths written into the database are those of the work folder: use a short neutral one
// (C:\ab-fixtures\v0.5.1, /tmp/ab-fixtures/v0.5.1).
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const [bridge, fixtureSource, work, output] = process.argv.slice(2);
if (!bridge || !fixtureSource || !work || !output) {
  console.error("usage: node scripts/make-db-fixture.mjs <agent-bridge> <fixture agent> <empty work folder> <output .db>");
  process.exit(2);
}
mkdirSync(work, { recursive: true });
if (readdirSync(work).length > 0) throw new Error(`${work} is not empty`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const data = join(work, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
const suffix = process.platform === "win32" ? ".exe" : "";
const agent = join(work, "bin", `agent-fixture${suffix}`);
mkdirSync(join(work, "bin"));
copyFileSync(fixtureSource, agent);

function cli(args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`agent-bridge ${args.join(" ")}: ${result.status} ${result.stderr}`);
  return result.stdout;
}
const port = await new Promise((done) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});
const info = () => JSON.parse(readFileSync(join(data, "daemon.json"), "utf8"));
async function api(method, path, body, expected = [200, 201, 202, 204]) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${info().token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!expected.includes(response.status)) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
async function until(what, check, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

const repo = join(work, "repo");
mkdirSync(repo);
const git = (...args) =>
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@agent-bridge.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", "-C", repo, ...args], { stdio: "pipe" });
git("init", "--quiet");
writeFileSync(join(repo, "README.md"), "fixture\n");
git("add", ".");
git("commit", "--quiet", "-m", "init");
git("worktree", "add", "--quiet", "-b", "feature", join(work, "repo-feature"));

cli(["start", "--port", String(port)]);
try {
  const version = (await api("GET", "/api/v1/status")).version;
  await api("POST", "/api/v1/agents", { id: "fixture-agent", name: "Fixture agent", command: agent, args: ["lines"], env: { API_URL: "http://localhost:9", MODE: "fixture" } });
  await api("POST", "/api/v1/agents", { id: "failing-agent", name: "Failing agent", command: agent, args: ["exit", "3"] });
  const imported = await api("POST", "/api/v1/agents/import", {
    profile: { format_version: 1, name: "Shared agent", program: `agent-fixture${suffix}`, args: ["args"], environment: { TOKEN: null }, adapter: null },
  });
  const project = await api("POST", "/api/v1/projects", { path: repo });
  await api("POST", `/api/v1/projects/${project.id}/worktrees/import`, { path: join(work, "repo-feature") });
  const failed = await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "failing-agent", name: "Failed run" });
  await until("the failed run to end", async () => (await api("GET", `/api/v1/sessions/${failed.id}`)).exit_code === 3);
  const kept = await api("POST", "/api/v1/sessions", { project_id: project.id, profile_id: "fixture-agent", name: "Stopped run" });
  await until("the agent to start", async () => (await api("GET", `/api/v1/sessions/${kept.id}`)).status === "running");
  await sleep(1000);
  await api("POST", `/api/v1/sessions/${kept.id}/stop`);
  await until("the stopped run to end", async () => !["running", "stopping"].includes((await api("GET", `/api/v1/sessions/${kept.id}`)).status));
  await api("POST", "/api/v1/notification-rules", {
    name: "Feature branch changed",
    trigger: { type: "git_changed" },
    scope: { kind: "project", id: project.id },
    desktop: false,
    cooldown_seconds: 120,
  });
  await api("PATCH", "/api/v1/preferences", { terminal: { scrollback_lines: 10000, font_size: 15 }, supervision: { retention_days: 14 } });
  await api("POST", "/api/v1/layouts", { name: "Review", layout: { root: { type: "group", id: "group-1", tabs: [kept.id, failed.id], active: kept.id } } });
  const active = await api("POST", "/api/v1/integration-tokens", { name: "Status bar", scopes: ["sessions:read", "events:read"] });
  const revoked = await api("POST", "/api/v1/integration-tokens", { name: "Old script", scopes: ["projects:read"], resources: { kind: "projects", ids: [project.id] } });
  await api("POST", `/api/v1/integration-tokens/${revoked.token.id}/revoke`);
  await api("POST", "/api/v1/integrations", {
    manifest_version: 1, id: "fixture-adapter", name: "Fixture adapter", version: "1.0.0", type: "adapter", agent: "Fixture",
    protocol_version: "1.0", permissions: ["agent-events:write"], capabilities: ["turn_started", "turn_completed"],
  });
  await api("POST", "/api/v1/integrations/fixture-adapter/enable", { confirm: true });
  await api("POST", "/api/v1/integrations/claude-code/enable", { confirm: true });
  const events = await api("GET", "/api/v1/supervision/events?limit=500");
  const notifications = await api("GET", "/api/v1/notifications?limit=200");
  console.log(
    JSON.stringify({
      version,
      project: project.id,
      sessions: [failed.id, kept.id],
      imported_profile: imported.id,
      tokens: { active: active.token.id, revoked: revoked.token.id },
      events: events.events.length,
      notifications: (notifications.notifications ?? notifications).length,
    }),
  );
} finally {
  cli(["stop", "--yes"]);
}
const database = join(data, "agent-bridge.db");
if (existsSync(`${database}-wal`) && readFileSync(`${database}-wal`).length > 0) throw new Error("the database log was not checkpointed at stop");
copyFileSync(database, output);
console.log(`wrote ${output}`);
