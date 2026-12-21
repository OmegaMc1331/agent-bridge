import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { binaryEnv, run } from "./harness.mjs";
import {
  candidate,
  failed,
  files,
  installWith,
  needsOlder,
  needsReal,
  ok,
  older,
  prepare,
  previous,
  server,
  uninstallWith,
} from "./suite.mjs";

// The schema of the candidate's database, and of the releases it updates
// from: a patch release keeps the schema of the release before it.
const CANDIDATE_SCHEMA = 5;
const SCHEMAS = { "0.3.0": 3, "0.4.0": 4, "0.5.0": 5, "0.5.1": 5, "1.0.0-rc.1": 5, "1.0.0-rc.2": 5, "1.0.0-rc.3": 5, "1.0.0-rc.4": 5, "1.0.0": 5 };

function schemaOf(release) {
  const schema = SCHEMAS[release.version];
  assert.ok(schema, `the schema of ${release.version} is known`);
  return schema;
}

// A release with the integration API has data an update must keep: a token
// that still works, and an imported profile that is still to be reviewed.
const withIntegrations = (release) => schemaOf(release) >= 5;

const volatile = (name) =>
  name.startsWith("logs") || name === "daemon.json" || name === "daemon.lock" || name.includes(".backup");

function persistent(box) {
  return Object.fromEntries(Object.entries(files(box.data)).filter(([name]) => !volatile(name)));
}

async function cli(box, binary, args) {
  return run(binary, args, { env: binaryEnv(box), timeout: 90_000 });
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function api(box, method, path, body) {
  const info = JSON.parse(readFileSync(join(box.data, "daemon.json"), "utf8"));
  const response = await fetch(`http://127.0.0.1:${info.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function started(box, version) {
  const binary = box.binary();
  const port = await freePort();
  ok(await cli(box, binary, ["start", "--port", String(port)]));
  box.defer(() => cli(box, binary, ["stop", "--yes"]));
  const status = JSON.parse((await cli(box, binary, ["status", "--json"])).stdout);
  assert.equal(status.running, true);
  assert.equal(status.version, version);
  const health = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
  assert.equal(health.status, 200);
}

async function stopped(box) {
  const binary = box.binary();
  ok(await cli(box, binary, ["stop", "--yes"]));
  assert.equal((await cli(box, binary, ["status"])).code, 3, "the daemon stopped when asked");
}

function repository(box) {
  const dir = join(box.root, "project");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "upgrade check\n");
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Upgrade check", "-c", "user.email=upgrade@example.invalid", ...args],
      {
        cwd: dir,
        stdio: "pipe",
      },
    );
  git("init", "-q");
  git("add", "README.md");
  git("commit", "-q", "-m", "Start");
  return dir;
}

async function seed(box) {
  const project = await api(box, "POST", "/api/v1/projects", {
    path: repository(box),
    name: "Upgrade check",
  });
  assert.equal(project.status, 201, JSON.stringify(project.body));
  const profile = await api(box, "POST", "/api/v1/agents", {
    id: "upgrade-check",
    name: "Upgrade check",
    command: process.execPath,
    args: ["-e", "console.log('kept')"],
  });
  assert.equal(profile.status, 201, JSON.stringify(profile.body));
  const session = await api(box, "POST", "/api/v1/sessions", {
    project_id: project.body.id,
    profile_id: "upgrade-check",
    name: "Kept session",
    cols: 80,
    rows: 24,
  });
  assert.equal(session.status, 201, JSON.stringify(session.body));
  for (let i = 0; i < 100; i++) {
    const current = await api(box, "GET", `/api/v1/sessions/${session.body.id}`);
    if (current.body.status !== "running" && current.body.status !== "starting") {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const group = "upgrade-group";
  const layout = await api(box, "POST", "/api/v1/layouts", {
    name: "Upgrade check",
    layout: {
      root: { type: "group", id: group, tabs: [session.body.id], active: session.body.id },
      focused_group: group,
      maximized_group: null,
    },
  });
  assert.equal(layout.status, 201, JSON.stringify(layout.body));
  const preferences = await api(box, "PATCH", "/api/v1/preferences", {
    confirm_before_stop: false,
    terminal: { theme: "nord", font_size: 15 },
    shortcuts: { "session.new": "Mod+Alt+J" },
  });
  assert.equal(preferences.status, 200, JSON.stringify(preferences.body));
}

async function seedIntegrations(box) {
  const token = await api(box, "POST", "/api/v1/integration-tokens", {
    name: "Upgrade check",
    scopes: ["events:read", "sessions:read"],
    expires_in_days: 30,
  });
  assert.equal(token.status, 201, JSON.stringify(token.body));
  const imported = await api(box, "POST", "/api/v1/agents/import", {
    profile: {
      format_version: 1,
      name: "Imported upgrade check",
      program: "node",
      args: ["--version"],
      environment: { UPGRADE_CHECK: "kept", UPGRADE_SECRET: null },
      adapter: null,
    },
  });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.verified, false);
  return { secret: token.body.secret, imported: imported.body.id };
}

async function integrationData(box, seeded) {
  const tokens = (await api(box, "GET", "/api/v1/integration-tokens")).body.map((token) => ({
    id: token.id,
    name: token.name,
    scopes: token.scopes,
    resources: token.resources,
    expires_at: token.expires_at,
    state: token.state,
  }));
  const imported = (await api(box, "GET", "/api/v1/agents")).body.find((item) => item.id === seeded.imported);
  const info = JSON.parse(readFileSync(join(box.data, "daemon.json"), "utf8"));
  const read = await fetch(`http://127.0.0.1:${info.port}/api/integrations/v1/sessions`, {
    headers: { authorization: `Bearer ${seeded.secret}` },
  });
  return {
    tokens,
    tokenWorks: read.status === 200,
    imported: {
      name: imported.name,
      command: imported.command,
      args: imported.args,
      verified: imported.verified,
    },
  };
}

// The Antigravity profile, which 1.0.0-rc.2 adds once to the data of an earlier version.
async function antigravity(box) {
  return (await api(box, "GET", "/api/v1/agents")).body
    .filter((profile) => profile.id === "antigravity")
    .map((profile) => ({ command: profile.command, args: profile.args }));
}

async function view(box) {
  const projects = (await api(box, "GET", "/api/v1/projects")).body;
  const profiles = (await api(box, "GET", "/api/v1/agents")).body;
  const sessions = (await api(box, "GET", "/api/v1/sessions")).body;
  const layouts = (await api(box, "GET", "/api/v1/layouts")).body;
  const preferences = (await api(box, "GET", "/api/v1/preferences")).body;
  return {
    projects: projects.map((project) => ({ id: project.id, name: project.name, path: project.path })),
    profiles: profiles
      .filter((profile) => profile.id === "upgrade-check")
      .map((profile) => ({
        id: profile.id,
        name: profile.name,
        command: profile.command,
        args: profile.args,
      })),
    sessions: sessions.map((session) => ({
      id: session.id,
      name: session.name,
      project: session.project_id,
    })),
    layouts: layouts.map((layout) => ({ id: layout.id, name: layout.name, root: layout.layout.root })),
    preferences: {
      confirmBeforeStop: preferences.confirm_before_stop,
      theme: preferences.terminal.theme,
      fontSize: preferences.terminal.font_size,
      shortcuts: preferences.shortcuts,
    },
  };
}

// Preferences are saved whole: the candidate writes them again, for the release before to read after it.
async function preferencesSaved(box) {
  for (const blink of [false, true]) {
    const saved = await api(box, "PATCH", "/api/v1/preferences", { terminal: { cursor_blink: blink } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.terminal.ctrl_v, "paste", "Ctrl+V pastes after an update");
  }
}

async function linkedToWorktrees(box, seeded) {
  let sessions = [];
  for (let i = 0; i < 100; i++) {
    sessions = (await api(box, "GET", "/api/v1/sessions")).body;
    if (sessions.every((session) => session.worktree_id)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const listed = await api(box, "GET", `/api/v1/projects/${seeded.projects[0].id}/worktrees`);
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const home = listed.body.worktrees.find((worktree) => worktree.home);
  assert.ok(home, "the project folder is its home working tree");
  assert.equal(home.origin, "imported");
  for (const session of sessions) {
    assert.equal(session.worktree_id, home.id, "the session is linked to the project's working tree");
    assert.equal(session.repository_id, listed.body.repository.id);
  }
}

// An update turns nothing on: no token exists, every built-in adapter is
// off, and profiles made before keep working without a new review.
async function integrationsStartOff(box) {
  const tokens = await api(box, "GET", "/api/v1/integration-tokens");
  assert.equal(tokens.status, 200, JSON.stringify(tokens.body));
  assert.deepEqual(tokens.body, []);
  await adaptersStayOff(box);
}

async function adaptersStayOff(box) {
  const integrations = await api(box, "GET", "/api/v1/integrations");
  assert.equal(integrations.status, 200, JSON.stringify(integrations.body));
  const builtIn = integrations.body.filter((integration) => integration.type === "builtin_adapter");
  assert.ok(builtIn.length >= 3, JSON.stringify(integrations.body));
  for (const integration of builtIn) {
    assert.equal(integration.enabled, false, `${integration.id} is off after the update`);
  }
  const profile = (await api(box, "GET", "/api/v1/agents")).body.find((item) => item.id === "upgrade-check");
  assert.equal(profile.verified, true, "a profile made before the update needs no new review");
  assert.equal(profile.adapter ?? null, null);
}

async function upgradeFrom(t, source) {
  const box = prepare(t);
  if (older) {
    server.publish(older.tag, older.assets);
  }
  server.publish(previous.tag, previous.assets);
  server.publish(candidate.tag, candidate.assets);

  ok(await installWith(box, { version: source.tag }));
  await started(box, source.version);
  await seed(box);
  const integrations = withIntegrations(source) ? await seedIntegrations(box) : null;
  const kept = integrations ? await integrationData(box, integrations) : null;
  if (kept) assert.equal(kept.tokenWorks, true);
  const seeded = await view(box);
  assert.equal(seeded.projects.length, 1);
  assert.equal(seeded.sessions.length, 1);
  assert.equal(seeded.layouts.length, 1);
  await stopped(box);
  const before = persistent(box);
  assert.ok(Object.keys(before).includes("agent-bridge.db"), Object.keys(before).join(", "));

  const update = await installWith(box);
  ok(update);
  assert.match(update.output, new RegExp(`updated from ${source.version} to ${candidate.version}`));
  assert.deepEqual(persistent(box), before, "the installer did not touch the data directory");
  await started(box, candidate.version);
  assert.deepEqual(await view(box), seeded, "projects, profiles, sessions, layouts and preferences are kept");
  assert.deepEqual(
    await antigravity(box),
    [{ command: "agy", args: [] }],
    "the Antigravity profile was added once",
  );
  await preferencesSaved(box);
  await linkedToWorktrees(box, seeded);
  if (integrations) {
    assert.deepEqual(
      await integrationData(box, integrations),
      kept,
      "tokens keep their scopes, resources and expiry and still work, and an imported profile still needs a review",
    );
    await adaptersStayOff(box);
  } else {
    await integrationsStartOff(box);
  }
  const backups = readdirSync(box.data).filter((name) =>
    /^agent-bridge\.db\.schema-\d+\.\d+\.backup$/.test(name),
  );
  if (schemaOf(source) < CANDIDATE_SCHEMA) {
    assert.ok(
      backups.some((name) => Number(/schema-(\d+)/.exec(name)[1]) < CANDIDATE_SCHEMA),
      "the database was copied before its schema was upgraded",
    );
  } else {
    assert.deepEqual(backups, [], "the schema did not change, so nothing was copied or upgraded");
  }
  await stopped(box);
  return { box, seeded };
}

test(
  `updates the published ${older?.tag ?? "older release"} to the candidate and keeps every piece of user data`,
  needsOlder,
  async (t) => {
    await upgradeFrom(t, older);
  },
);

test(
  `updates the published ${previous?.tag ?? "previous release"} to the candidate, then reinstalls, downgrades and uninstalls it`,
  needsReal,
  async (t) => {
    const { box, seeded } = await upgradeFrom(t, previous);
    const binary = box.binary();

    const same = await installWith(box);
    ok(same);
    assert.match(same.output, new RegExp(`Agent Bridge ${candidate.version} is already installed`));

    const installed = readFileSync(binary);
    const refused = await installWith(box, { version: previous.tag, nonInteractive: true });
    failed(
      refused,
      new RegExp(`refusing to replace ${candidate.version} with the older ${previous.version}`),
    );
    assert.deepEqual(readFileSync(binary), installed);

    const downgraded = await installWith(box, { version: previous.tag, allowDowngrade: true });
    ok(downgraded);
    assert.match(downgraded.output, /database upgrades only go forward/);
    assert.equal((await cli(box, binary, ["--version"])).stdout.trim(), `agent-bridge ${previous.version}`);
    if (schemaOf(previous) < CANDIDATE_SCHEMA) {
      const upgraded = persistent(box)["agent-bridge.db"];
      const refusedStart = await cli(box, binary, ["start", "--port", String(await freePort())]);
      assert.notEqual(refusedStart.code, 0, refusedStart.output);
      assert.match(refusedStart.output, new RegExp(`schema version ${CANDIDATE_SCHEMA}`));
      assert.equal(
        persistent(box)["agent-bridge.db"],
        upgraded,
        "the older version left the upgraded database alone",
      );
    } else {
      // Same schema: the release before reads the data as it left it.
      await started(box, previous.version);
      assert.deepEqual(await view(box), seeded, "the release before still reads the data");
      assert.deepEqual(
        await antigravity(box),
        [{ command: "agy", args: [] }],
        "the release before keeps the Antigravity profile",
      );
      await stopped(box);
    }

    ok(await installWith(box));
    const data = persistent(box);
    const removed = await uninstallWith(box);
    ok(removed);
    assert.match(removed.output, new RegExp(`Agent Bridge ${candidate.version} was uninstalled`));
    assert.equal(existsSync(binary), false);
    assert.deepEqual(persistent(box), data, "the uninstaller kept the data directory");

    ok(await installWith(box));
    await started(box, candidate.version);
    assert.deepEqual(
      await view(box),
      seeded,
      "the data is still there after uninstalling and installing again",
    );
    await stopped(box);
  },
);
