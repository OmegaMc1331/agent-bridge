#!/usr/bin/env node
// Failure journeys of RC-F15 (v1.0.0-rc.1 qualification), in a clean data folder: what a person sees
// when something is missing or wrong. Prints each journey with the messages and exit codes actually
// received, so the troubleshooting guide quotes them as they are.
//
//   node scripts/ux-journeys.mjs <agent-bridge> <fixture agent>
//
// Nothing here opens a browser: the first start uses --no-browser, and the sign-in link it prints is
// shortened before it is recorded.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const [bridge, fixture] = process.argv.slice(2);
if (!bridge || !fixture) {
  console.error("usage: node scripts/ux-journeys.mjs <agent-bridge> <fixture agent>");
  process.exit(2);
}
const windows = process.platform === "win32";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const work = mkdtempSync(join(tmpdir(), "ab-journeys-"));
const data = join(work, "data");
const baseEnv = { ...process.env, AGENT_BRIDGE_HOME: data, AGENT_BRIDGE_PORT: "" };
const journeys = [];
const clean = (text) =>
  text
    .replaceAll(work, "<work>")
    .replace(/(code|token|launch)=[A-Za-z0-9_-]{8,}/g, "$1=<redacted>")
    .replace(/abt_[0-9a-f]{16}_[0-9a-f]{64}/g, "abt_<redacted>")
    .trim();

// Paths and secrets out of everything recorded, in strings at any depth.
function scrub(value) {
  if (typeof value === "string") return clean(value.replaceAll(work.replaceAll("\\", "/"), "<work>"));
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)]));
  return value;
}
function createToken(args) {
  const result = spawnSync(bridge, ["token", "create", ...args, "--json"], { env: baseEnv, encoding: "utf8" });
  const created = JSON.parse(result.stdout);
  return { secret: created.secret, id: created.token?.id ?? created.id };
}
function run(args, env = baseEnv) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8", timeout: 60_000 });
  return { command: `agent-bridge ${args.join(" ")}`, code: result.status, stdout: clean(result.stdout ?? ""), stderr: clean(result.stderr ?? "") };
}
async function freePort() {
  return new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}
function repository(name) {
  const path = join(work, name);
  mkdirSync(path);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Journey", "-c", "user.email=journey@agent-bridge.invalid", "-c", "commit.gpgsign=false", "-C", path, ...args], { stdio: "pipe" });
  git("init", "--quiet");
  writeFileSync(join(path, "README.md"), `${name}\n`);
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  return { path, git };
}
let port;
const owner = () => JSON.parse(readFileSync(join(data, "daemon.json"), "utf8")).token;
async function api(token, method, path, body, version) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(version ? { "Agent-Bridge-API-Version": version } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, body: json };
}
async function until(check, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(250);
  }
}
function record(name, steps, verdict) {
  journeys.push(scrub({ name, steps, verdict }));
}

try {
  // Daemon stopped: the commands say so and how to start it.
  record("Agent Bridge is not running", [run(["status"]), run(["sessions", "list"]), run(["open"])], "exit code 3 and a sentence saying how to start it");

  // First launch, without a browser.
  port = await freePort();
  const first = run(["--no-browser", "--port", String(port)]);
  record("First launch with --no-browser", [first, run(["status"])], "starts in the background and prints a single-use sign-in link");

  // Port held by another program.
  const holder = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => holder.once("listening", done));
  const held = holder.address().port;
  const otherHome = { ...baseEnv, AGENT_BRIDGE_HOME: join(work, "other-data") };
  record("Port already in use", [run(["start", "--port", String(held)], otherHome)], "refused, names the port, suggests --port, changes nothing");
  holder.close();

  const token = owner();
  await api(token, "POST", "/api/v1/agents", { id: "missing", name: "Missing agent", command: "agent-bridge-no-such-agent", args: [] });
  const notProgram = join(work, windows ? "notes.txt" : "notes");
  writeFileSync(notProgram, "not a program\n");
  await api(token, "POST", "/api/v1/agents", { id: "invalid", name: "Not a program", command: notProgram, args: [] });
  await api(token, "POST", "/api/v1/agents", { id: "fixture", name: "Fixture", command: fixture, args: ["lines"] });
  const repo = repository("repo");
  const project = (await api(token, "POST", "/api/v1/projects", { path: repo.path })).body;

  // An agent that is not installed, and a program that cannot run.
  for (const [profile, name] of [
    ["missing", "Agent not installed"],
    ["invalid", "Profile pointing to a file that is not a program"],
  ]) {
    const created = await api(token, "POST", "/api/v1/sessions", { project_id: project.id, profile_id: profile, name });
    const session = created.body?.id
      ? await until(async () => {
          const read = await api(token, "GET", `/api/v1/sessions/${created.body.id}`);
          return read.body && !["starting", "running"].includes(read.body.status) ? read : null;
        })
      : null;
    const events = created.body?.id
      ? (await api(token, "GET", `/api/v1/supervision/events?limit=20&session_id=${created.body.id}`)).body
      : null;
    record(name, [
      { request: "POST /api/v1/sessions", status: created.status, body: created.body && { status: created.body.status, error: created.body.error } },
      { request: "GET /api/v1/sessions/{id}", status: session?.status, body: session?.body && { status: session.body.status, error: session.body.error, exit_code: session.body.exit_code } },
      { request: "supervision events", kinds: events?.events?.map((event) => `${event.kind}${event.message ? `: ${clean(event.message)}` : ""}`) },
    ], "the session is marked failed with the reason; nothing is retried by itself");
  }

  // A working tree deleted outside Agent Bridge.
  const treePath = join(work, "repo-feature");
  repo.git("worktree", "add", "--quiet", "-b", "feature", treePath);
  const tree = (await api(token, "POST", `/api/v1/projects/${project.id}/worktrees/import`, { path: treePath })).body;
  rmSync(treePath, { recursive: true, force: true });
  const seen = await until(async () => {
    const read = await api(token, "GET", `/api/v1/worktrees/${tree.id}`);
    return read.body?.missing || read.body?.state === "missing" ? read : null;
  }, 30_000);
  const startIn = await api(token, "POST", "/api/v1/sessions", { project_id: project.id, worktree_id: tree.id, profile_id: "fixture", name: "In a deleted tree" });
  record("Working tree deleted outside Agent Bridge", [
    { request: "GET /api/v1/worktrees/{id}", status: seen?.status, body: seen?.body && { missing: seen.body.missing, state: seen.body.state } },
    { request: "POST /api/v1/sessions in it", status: startIn.status, body: startIn.body },
  ], "shown as missing; starting a session there is refused with a reason");

  // Tokens: a scope missing, a token revoked.
  const scoped = createToken(["--name", "Journey", "--scope", "sessions:read"]);
  const noScope = await api(scoped.secret, "GET", "/api/integrations/v1/projects", undefined, "1.1");
  const revokedToken = createToken(["--name", "Revoked", "--scope", "sessions:read"]);
  const revoke = run(["token", "revoke", revokedToken.id, "--yes"]);
  const afterRevoke = await api(revokedToken.secret, "GET", "/api/integrations/v1/sessions", undefined, "1.1");
  const limited = createToken(["--name", "Limited", "--scope", "events:read", "--project", project.id]);
  const oldVersion = await api(limited.secret, "GET", "/api/integrations/v1/events");
  const missingProject = await api(scoped.secret, "GET", `/api/integrations/v1/sessions/00000000-0000-4000-8000-000000000000`, undefined, "1.1");
  record("Integration token without the scope", [{ status: noScope.status, body: noScope.body }], "403 naming the scope");
  record("Integration token revoked", [{ revoke: revoke.stdout || revoke.stderr, code: revoke.code }, { status: afterRevoke.status, body: afterRevoke.body }], "401 token_revoked");
  record("Token limited to a project, API 1.0", [{ status: oldVersion.status, body: oldVersion.body }], "400 api_version_required naming the header");
  record("Resource out of reach", [{ status: missingProject.status, body: missingProject.body }], "404, as if it did not exist");

  // Git not installed: a daemon whose PATH has no git.
  run(["stop", "--yes"]);
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const noGitPath = (process.env[pathKey] ?? "")
    .split(delimiter)
    .filter((entry) => {
      const lower = entry.toLowerCase();
      return !lower.includes("git") && !spawnSync(join(entry, windows ? "git.exe" : "git"), ["--version"]).stdout?.length;
    })
    .join(delimiter);
  const noGitEnv = { ...baseEnv, [pathKey]: noGitPath };
  port = await freePort();
  const started = run(["start", "--port", String(port)], noGitEnv);
  const other = repository("second");
  const importWithoutGit = await api(owner(), "POST", "/api/v1/projects", { path: other.path });
  const status = await api(owner(), "GET", "/api/v1/status");
  record("Git not installed", [
    started,
    { request: "POST /api/v1/projects", status: importWithoutGit.status, body: importWithoutGit.body },
    { request: "GET /api/v1/status", git: status.body?.git ?? null },
  ], "the workspace starts; adding a project says Git is needed");
  run(["stop", "--yes"], noGitEnv);
} finally {
  spawnSync(bridge, ["stop", "--yes"], { env: baseEnv });
  await sleep(500);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
console.log(JSON.stringify({ platform: `${process.platform}-${process.arch}`, journeys }, null, 2));
