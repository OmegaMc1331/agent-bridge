#!/usr/bin/env node
// Checks the example from end to end with a real Agent Bridge: registers the
// manifest, turns the adapter on, starts the example agent in a session and
// reads back what it reported. Everything happens in a temporary folder.
//
//   node examples/custom-adapter/check.mjs path/to/agent-bridge

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(process.argv[2] ?? "");
if (!process.argv[2] || !fs.existsSync(bin)) {
  console.error("usage: node check.mjs path/to/agent-bridge");
  process.exit(2);
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ab-adapter-example-"));
const data = path.join(home, "data");
const port = await new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

function cli(...args) {
  return execFileSync(bin, args, {
    env: { ...process.env, AGENT_BRIDGE_HOME: data, AGENT_BRIDGE_PORT: "" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function admin(method, route, body) {
  const owner = JSON.parse(fs.readFileSync(path.join(data, "daemon.json"), "utf8")).token;
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${owner}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.ok(response.ok, `${method} ${route}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function until(what, check) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const found = check();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

cli("start", "--port", String(port));
try {
  const project = path.join(home, "project");
  fs.mkdirSync(project);
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Example", "-c", "user.email=example@agent-bridge.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", "-C", project, ...args],
      { stdio: "ignore" },
    );
  git("init", "--quiet");
  fs.writeFileSync(path.join(project, "README.md"), "example\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  const registered = JSON.parse(cli("integrations", "add", path.join(here, "manifest.json"), "--json"));
  assert.equal(registered.status, "disabled");
  const enabled = JSON.parse(cli("integrations", "enable", "example-agent", "--yes", "--json"));
  assert.equal(enabled.enabled, true);
  assert.deepEqual(enabled.granted_permissions, ["agent-events:write"]);

  const { id: projectId } = await admin("POST", "/api/v1/projects", { path: project });
  await admin("POST", "/api/v1/agents", {
    id: "example-agent",
    name: "Example agent",
    command: process.execPath,
    args: [path.join(here, "agent.mjs"), "--auto"],
    adapter: "example-agent",
  });
  const session = await admin("POST", "/api/v1/sessions", {
    project_id: projectId,
    profile_id: "example-agent",
    cols: 100,
    rows: 30,
  });

  const shown = await until("the agent to wait for a request", () => {
    const value = JSON.parse(cli("sessions", "show", session.id, "--json"));
    return value.agent_state === "waiting_for_input" ? value : undefined;
  });
  assert.equal(shown.agent.adapter, "example-agent");
  assert.equal(shown.agent.freshness, "fresh");

  const page = JSON.parse(cli("events", "list", "--category", "agent", "--session", session.id, "--json"));
  const kinds = page.events.map((event) => event.kind).reverse();
  assert.deepEqual(kinds, [
    "agent_connected",
    "agent_turn_started",
    "agent_approval_requested",
    "agent_approval_resolved",
    "agent_turn_completed",
    "agent_input_requested",
  ]);
  for (const event of page.events) assert.equal(event.source, "adapter");

  const disabled = JSON.parse(cli("integrations", "disable", "example-agent", "--json"));
  assert.ok(disabled.ended_runs >= 1);
  const after = JSON.parse(cli("sessions", "show", session.id, "--json"));
  assert.equal(after.agent_state, "unknown");
  cli("integrations", "remove", "example-agent", "--yes");
  console.log("The example adapter reported:", kinds.join(", "));
} finally {
  try {
    cli("stop", "--yes");
  } catch {
    // Already stopped.
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
