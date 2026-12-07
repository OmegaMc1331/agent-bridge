// The SDK against a real Agent Bridge, started from the binary named by
// AGENT_BRIDGE_BIN, with agents played by the test fixture named by
// AGENT_BRIDGE_FIXTURE. Both are built by `cargo build`.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { inspect } from "node:util";

import { AdapterClient, AgentBridgeClient, AgentBridgeError } from "../dist/index.js";

const BIN = process.env.AGENT_BRIDGE_BIN;
const FIXTURE = process.env.AGENT_BRIDGE_FIXTURE;
const WAIT_MS = 20_000;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function until(what, check) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const found = await check();
    if (found !== undefined && found !== null && found !== false) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function git(repo, ...args) {
  execFileSync(
    "git",
    [
      "-c", "user.name=SDK Tests",
      "-c", "user.email=sdk@agent-bridge.invalid",
      "-c", "init.defaultBranch=main",
      "-c", "commit.gpgsign=false",
      "-C", repo,
      ...args,
    ],
    { stdio: "ignore" },
  );
}

class Daemon {
  constructor(home, port) {
    this.home = home;
    this.port = port;
    this.data = path.join(home, "data");
    this.url = `http://127.0.0.1:${port}`;
  }

  run(...args) {
    return execFileSync(BIN, args, {
      env: { ...process.env, AGENT_BRIDGE_HOME: this.data, AGENT_BRIDGE_PORT: "" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  get owner() {
    return JSON.parse(fs.readFileSync(path.join(this.data, "daemon.json"), "utf8")).token;
  }

  async admin(method, route, body) {
    const response = await fetch(`${this.url}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.owner}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  async token(scopes, resources) {
    const created = await this.admin("POST", "/api/v1/integration-tokens", {
      name: "sdk test",
      scopes,
      ...(resources ? { resources } : {}),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.secret;
  }
}

const ALL = [
  "projects:read",
  "repositories:read",
  "worktrees:read",
  "git:status:read",
  "sessions:read",
  "executions:read",
  "metrics:read",
  "events:read",
  "notifications:read",
];

test("the SDK reads, follows and reports against a real Agent Bridge", { skip: !BIN || !FIXTURE ? "set AGENT_BRIDGE_BIN and AGENT_BRIDGE_FIXTURE" : false, timeout: 120_000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ab-sdk-"));
  const daemon = new Daemon(home, await freePort());
  daemon.run("start", "--port", String(daemon.port));
  try {
    const repo = path.join(home, "sdk repo");
    fs.mkdirSync(repo);
    git(repo, "init", "--quiet");
    fs.writeFileSync(path.join(repo, "README.md"), "sdk\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "init");
    const project = await daemon.admin("POST", "/api/v1/projects", { path: repo });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    await daemon.admin("GET", `/api/v1/projects/${project.body.id}/worktrees`);
    const holder = await daemon.admin("POST", "/api/v1/agents", {
      id: "holder", name: "Holder", command: FIXTURE, args: ["args"],
    });
    assert.equal(holder.status, 201, JSON.stringify(holder.body));

    const secret = await daemon.token(ALL);
    const client = new AgentBridgeClient({ baseUrl: daemon.url, token: secret });
    assert.ok(!inspect(client).includes(secret));
    const info = await client.checkCompatible();
    assert.equal(info.api_version, "1.1");
    assert.deepEqual(info.api_versions, ["1.0", "1.1"]);
    assert.equal(info.caller.kind, "integration_token");
    const capabilities = await client.capabilities();
    assert.ok(capabilities.scopes.some((scope) => scope.scope === "events:read" && scope.granted));
    assert.ok(capabilities.agent_event_types.includes("turn_completed"));

    const projects = await client.projects();
    assert.equal(projects.length, 1);
    assert.equal((await client.project(projects[0].id)).name, projects[0].name);
    assert.equal((await client.repositories()).length, 1);
    const worktrees = await client.worktrees({ projectId: projects[0].id });
    assert.equal(worktrees.length, 1);
    assert.equal((await client.worktreeStatus(worktrees[0].id)).branch, "main");

    const subscription = await client.subscribe();
    assert.equal((await subscription.next()).type, "ready");
    const session = await daemon.admin("POST", "/api/v1/sessions", {
      project_id: project.body.id, profile_id: "holder", cols: 80, rows: 24,
    });
    assert.equal(session.status, 201, JSON.stringify(session.body));
    let first;
    while (!first) {
      const item = await subscription.next();
      if (item?.type === "event") first = item.event;
    }
    assert.equal(first.session_id, session.body.id);
    subscription.close();

    const sessions = await client.sessions();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].agent_state, "unknown");
    assert.equal((await client.executions(session.body.id, 5)).length, 1);
    assert.equal((await client.metrics(session.body.id, "5m")).range, "5m");

    const stopped = await daemon.admin("POST", `/api/v1/sessions/${session.body.id}/stop`);
    assert.equal(stopped.status, 200);
    const exited = await until("the exit in the journal", async () => {
      for await (const event of client.eventsAfter({}, first.id)) {
        if (event.kind === "session_exited") return event;
      }
      return undefined;
    });
    const page = await client.events({}, { latest: true }, 1);
    assert.equal(page.events.length, 1);
    assert.ok(page.more);
    assert.ok((await client.events({}, { before: page.before_id }, 500)).events.length > 0);

    const resumed = await client.subscribe({}, { after: first.id });
    for (;;) {
      const item = await resumed.next();
      if (item?.type === "event" && item.event.id === exited.id) break;
    }
    assert.equal(resumed.lastEventId, exited.id);
    await resumed.reconnect();
    resumed.close();
    assert.equal(typeof exited.sequence, "number", "a token that reaches everything sees sequences");

    // A token limited to the project reads the same events, without the
    // sequences that count those of the whole computer.
    const scoped = new AgentBridgeClient({
      baseUrl: daemon.url,
      token: await daemon.token(["events:read", "notifications:read"], {
        kind: "projects",
        ids: [project.body.id],
      }),
    });
    const mine = [];
    for await (const event of scoped.eventsAfter({}, first.id)) mine.push(event);
    assert.ok(mine.some((event) => event.id === exited.id));
    assert.ok(mine.every((event) => event.sequence === undefined));
    const replay = await scoped.subscribe({}, { after: first.id });
    for (;;) {
      const item = await replay.next();
      if (item?.type === "event" && item.event.id === exited.id) break;
    }
    replay.close();
    await scoped.notifications();

    const controller = new AbortController();
    const cancelled = await client.subscribe({}, { signal: controller.signal });
    assert.equal((await cancelled.next()).type, "ready");
    controller.abort();
    await assert.rejects(cancelled.next(), (error) => error instanceof AgentBridgeError);

    assert.ok(Array.isArray((await client.notifications()).items));

    const narrow = new AgentBridgeClient({ baseUrl: daemon.url, token: await daemon.token(["projects:read"]) });
    await assert.rejects(narrow.sessions(), (error) => error.kind === "forbidden" && error.code === "insufficient_scope");
    await assert.rejects(client.session("00000000-0000-4000-8000-000000000000"), (error) => error.kind === "not_found");
    const forged = new AgentBridgeClient({ baseUrl: daemon.url, token: `abt_${"0".repeat(16)}_${"1".repeat(64)}` });
    await assert.rejects(forged.info(), (error) => error.kind === "unauthorized" && error.code === "invalid_token" && !error.message.includes("1111"));

    // An adapter registered from a manifest, turned on and given to a profile.
    const registered = await daemon.admin("POST", "/api/v1/integrations", {
      manifest_version: 1, id: "sdk-adapter", name: "SDK adapter", version: "1.0.0",
      type: "adapter", agent: "Fixture", protocol_version: "1.0",
      permissions: ["agent-events:write"], capabilities: ["turn_started", "turn_completed"],
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    assert.equal((await daemon.admin("POST", "/api/v1/integrations/sdk-adapter/enable", { confirm: true })).status, 200);
    const names = ["AGENT_BRIDGE_URL", "AGENT_BRIDGE_ADAPTER_TOKEN", "AGENT_BRIDGE_ADAPTER", "AGENT_BRIDGE_SESSION_ID", "AGENT_BRIDGE_EXECUTION_ID"];
    const observedProfile = await daemon.admin("POST", "/api/v1/agents", {
      id: "observed", name: "Observed", command: FIXTURE, args: ["write-env", "env.json", ...names], adapter: "sdk-adapter",
    });
    assert.equal(observedProfile.status, 201, JSON.stringify(observedProfile.body));
    const observed = await daemon.admin("POST", "/api/v1/sessions", {
      project_id: project.body.id, profile_id: "observed", cols: 80, rows: 24,
    });
    assert.equal(observed.status, 201, JSON.stringify(observed.body));
    const env = await until("the adapter environment", () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(repo, "env.json"), "utf8"));
      } catch {
        return undefined;
      }
    });
    const adapter = AdapterClient.fromEnvironment(env);
    const receipt = await adapter.send({ eventType: "turn_started" });
    assert.equal(receipt.status, "accepted");
    assert.equal(receipt.state, "turn_running");
    const eventId = crypto.randomUUID();
    await adapter.send({ eventType: "turn_completed" }, { eventId, sequence: null });
    assert.equal((await adapter.send({ eventType: "turn_completed" }, { eventId, sequence: null })).status, "duplicate");
    await assert.rejects(
      adapter.send({ eventType: "approval_requested", detail: "free text" }),
      (error) => error.kind === "rejected" && error.status === 400,
    );
    const reported = await client.session(observed.body.id);
    assert.equal(reported.agent_state, "turn_completed");
    assert.equal(reported.agent.adapter, "sdk-adapter");
  } finally {
    try {
      daemon.run("stop", "--yes");
    } catch {
      // Already stopped.
    }
  }
  const gone = new AgentBridgeClient({ baseUrl: daemon.url, token: "abt_0123456789abcdef_0", timeoutMs: 3000 });
  await assert.rejects(gone.info(), (error) => ["unavailable", "timeout"].includes(error.kind));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});
