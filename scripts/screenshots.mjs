#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    out: { type: "string", default: "docs/images" },
    projects: { type: "string" },
    channel: { type: "string" },
  },
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { chromium } = require("@playwright/test");

const windows = process.platform === "win32";
const suffix = windows ? ".exe" : "";
const shell = windows
  ? {
      name: "PowerShell",
      command: "powershell",
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NoExit",
        "-Command",
        "function prompt { 'PS ' + (Split-Path -Leaf (Get-Location)) + '> ' }",
      ],
      env: {},
    }
  : {
      name: "Bash",
      command: "bash",
      args: ["--norc", "--noprofile"],
      env: { PS1: "\\W $ " },
    };

function binary(name, override) {
  if (override) return resolve(override);
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(
    Boolean,
  );
  for (const profile of ["release", "debug"]) {
    for (const target of targets) {
      const candidate = join(target, profile, `${name}${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    `no build of ${name}; run cargo build -p agent-bridge -p bridge-fixture first`,
  );
}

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

const bridge = binary("agent-bridge", process.env.AGENT_BRIDGE_BIN);
const fixture = binary("bridge-fixture", process.env.BRIDGE_FIXTURE_BIN);
const out = resolve(root, options.out);
const port = await freePort();
const home = realpathSync.native(
  mkdtempSync(join(os.tmpdir(), "agent-bridge-shots-")),
);
const demo = options.projects
  ? realpathSync.native(
      mkdtempSync(join(resolve(options.projects), "projects-")),
    )
  : home;
const env = { ...process.env, AGENT_BRIDGE_HOME: join(home, "data") };
delete env.AGENT_BRIDGE_PORT;
const run = (...args) =>
  spawnSync(bridge, args, { env, encoding: "utf8", timeout: 60_000 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function git(cwd, args) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Agent Bridge Demo",
      "-c",
      "user.email=demo@agent-bridge.invalid",
      "-c",
      "init.defaultBranch=main",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "pipe" },
  );
}

function repository(name, commits) {
  const path = join(demo, name);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  for (const [file, message] of commits) {
    writeFileSync(join(path, file), `${message}\n`);
    git(path, ["add", "."]);
    git(path, ["commit", "--quiet", "-m", message]);
  }
  return path;
}

async function api(token, method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${method} ${path} failed (${response.status}): ${text}`);
  return text ? JSON.parse(text) : null;
}

function typeHidden(token, sessionId, text) {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`,
    ["agent-bridge.v1", `auth.${token}`],
  );
  return new Promise((typed, fail) => {
    socket.onerror = () => fail(new Error("terminal socket failed"));
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      if (JSON.parse(event.data).type !== "attached") return;
      socket.send(JSON.stringify({ type: "visibility", visible: false }));
      socket.send(new TextEncoder().encode(text));
      setTimeout(() => {
        socket.close();
        typed();
      }, 300);
    };
  });
}

function toastsGone(page) {
  return page.waitForFunction(
    () => !document.querySelector('div.fixed[aria-live="polite"] > div'),
    null,
    { timeout: 15_000 },
  );
}

async function shoot(page, name) {
  await sleep(400);
  await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(`${name}.png`);
}

const group = (id, tabs, active = tabs[0] ?? null) => ({
  type: "group",
  id,
  tabs,
  active,
});

let browser;
try {
  const started = run("start", "--port", String(port));
  if (started.status !== 0)
    throw new Error(`agent-bridge start failed: ${started.stderr}`);
  const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(
    run("--no-browser", "--port", String(port)).stdout,
  )?.[1];
  if (!link) throw new Error("no sign-in link");

  const repos = {
    api: repository("payments-api", [
      ["README.md", "Initial commit"],
      ["server.rs", "Add the HTTP server"],
      ["auth.rs", "Check tokens on every request"],
      ["limits.rs", "Limit request bodies to 1 MiB"],
    ]),
    web: repository("storefront", [
      ["README.md", "Initial commit"],
      ["cart.tsx", "Show the cart total"],
    ]),
    docs: repository("handbook", [["README.md", "Initial commit"]]),
  };

  mkdirSync(out, { recursive: true });
  browser = await chromium.launch({ channel: options.channel });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "dark",
  });
  const page = await context.newPage();
  await page.goto(link);
  await page.getByTestId("welcome").waitFor();
  const token = await page.evaluate(() =>
    window.localStorage.getItem("agent-bridge.token"),
  );

  await api(token, "POST", "/api/v1/agents", {
    id: "shell",
    name: shell.name,
    command: shell.command,
    args: shell.args,
    env: shell.env,
  });
  await api(token, "POST", "/api/v1/agents", {
    id: "build-log",
    name: "Build log",
    command: fixture,
    args: ["history", "18", "build"],
  });
  await api(token, "POST", "/api/v1/agents", {
    id: "echo",
    name: "Echo",
    command: fixture,
    args: ["lines"],
  });

  const projects = {};
  for (const [key, path] of Object.entries(repos))
    projects[key] = await api(token, "POST", "/api/v1/projects", { path });
  const start = (project, profile, name) =>
    api(token, "POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: profile,
      name,
      cols: 100,
      rows: 30,
    });
  const shellSession = await start(
    projects.api,
    "shell",
    "Review auth changes",
  );
  const build = await start(projects.api, "build-log", "Build and test");
  const echo = await start(projects.web, "echo", "Cart total fix");
  const notes = await start(projects.docs, "echo", "Release notes");
  await api(token, "PATCH", `/api/v1/projects/${projects.api.id}`, {
    favorite: true,
  });

  const workspace = await api(token, "GET", "/api/v1/workspace");
  await api(token, "PUT", "/api/v1/workspace", {
    ...workspace,
    layout: {
      root: {
        type: "split",
        id: "split-1",
        direction: "horizontal",
        ratio: 0.56,
        children: [
          group("group-1", [shellSession.id, build.id]),
          group("group-2", [echo.id, notes.id]),
        ],
      },
      focused_group: "group-1",
      maximized_group: null,
    },
    selected_project: projects.api.id,
    recent_sessions: [shellSession.id, echo.id, build.id],
  });

  await page.reload();
  const terminals = page.getByTestId("terminal");
  await terminals.first().waitFor();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-testid="terminal"]')].every(
        (element) => element.getAttribute("data-phase") === "live",
      ),
    undefined,
    { timeout: 30_000 },
  );
  await sleep(windows ? 2500 : 800);
  await terminals.first().click();
  for (const line of [
    "git --no-pager log --oneline",
    "git status --short --branch",
  ]) {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
    await sleep(900);
  }
  await terminals.nth(1).click();
  await page.keyboard.type("checkout totals now round per line");
  await page.keyboard.press("Enter");
  await typeHidden(
    token,
    notes.id,
    "draft the v0.4.0 notes" + String.fromCharCode(13),
  );
  await page
    .getByTestId("tab")
    .filter({ hasText: "Release notes" })
    .getByTestId("unread")
    .waitFor();
  await terminals.first().click();
  await shoot(page, "workspace");

  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+Shift+F" : "Control+Shift+F",
  );
  const search = page.getByTestId("terminal-search");
  await search.waitFor();
  await search.getByRole("textbox", { name: "Find in terminal" }).fill("token");
  await search.getByTestId("search-count").filter({ hasText: /of/ }).waitFor();
  await shoot(page, "terminal-search");
  await page.keyboard.press("Escape");

  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+Shift+P" : "Control+Shift+P",
  );
  await page.getByTestId("command-palette").waitFor();
  await page.keyboard.type("split");
  await shoot(page, "command-palette");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  await shoot(page, "terminal-preferences");
  await page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("button", { name: "Shortcuts" })
    .click();
  await shoot(page, "keyboard-shortcuts");
  await page.keyboard.press("Escape");

  const worktree = async (branch) => {
    let operation = await api(
      token,
      "POST",
      `/api/v1/projects/${projects.api.id}/worktrees`,
      { mode: "new_branch", branch },
    );
    while (operation.state === "running") {
      await sleep(200);
      operation = await api(
        token,
        "GET",
        `/api/v1/git/operations/${operation.id}`,
      );
    }
    if (operation.state !== "succeeded")
      throw new Error(`creating ${branch} failed: ${operation.error}`);
    return api(token, "GET", `/api/v1/worktrees/${operation.worktree_id}`);
  };
  const limits = await worktree("feature/rate-limits");
  await worktree("feature/audit-log");
  writeFileSync(
    join(limits.path, "limits.rs"),
    "Limit request bodies to 1 MiB\nAllow 100 requests per minute and token\n",
  );
  git(limits.path, ["commit", "--quiet", "-am", "Count requests per token"]);
  writeFileSync(
    join(limits.path, "server.rs"),
    "Add the HTTP server\nAnswer 429 with Retry-After\n",
  );
  writeFileSync(
    join(limits.path, "retry.rs"),
    "Compute Retry-After from the oldest request in the window\n",
  );
  const limitsSession = await api(token, "POST", "/api/v1/sessions", {
    project_id: projects.api.id,
    worktree_id: limits.id,
    profile_id: "shell",
    name: "Rate limits",
    cols: 100,
    rows: 30,
  });
  const current = await api(token, "GET", "/api/v1/workspace");
  await api(token, "PUT", "/api/v1/workspace", {
    ...current,
    layout: {
      root: group("group-1", [limitsSession.id, shellSession.id]),
      focused_group: "group-1",
      maximized_group: null,
    },
    selected_project: projects.api.id,
  });
  await page.reload();
  const shown = page.getByTestId("terminal").first();
  await shown.waitFor();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="terminal"]')
        ?.getAttribute("data-phase") === "live",
    undefined,
    { timeout: 30_000 },
  );
  await sleep(windows ? 2500 : 800);
  await shown.click();
  await page.keyboard.type("git status --short --branch");
  await page.keyboard.press("Enter");
  await sleep(900);

  await page.getByRole("button", { name: /Show the Git panel/ }).click();
  const panel = page.getByTestId("git-panel");
  await panel
    .getByLabel("Working tree shown in the Git panel")
    .selectOption(`w:${limits.id}`);
  await panel
    .getByTestId("git-panel-context")
    .filter({ hasText: "feature/rate-limits" })
    .waitFor();
  const tab = async (name) => {
    await panel.getByRole("tab", { name }).click();
    await panel
      .getByRole("tab", { name, selected: true })
      .waitFor({ timeout: 10_000 });
  };
  await tab("Changes");
  await panel
    .getByTestId("changes-view")
    .getByRole("region", { name: "Unstaged" })
    .getByRole("button", { name: /server\.rs/ })
    .click();
  await panel
    .getByTestId("diff-viewer")
    .filter({ hasText: "Retry-After" })
    .waitFor();
  await shoot(page, "git-changes");
  await panel
    .getByTestId("diff-detail")
    .getByRole("button", { name: "Back" })
    .click();

  await tab("History");
  await panel
    .getByRole("list", { name: "Commits" })
    .getByRole("button", { name: /Count requests per token/ })
    .click();
  await panel
    .getByTestId("commit-detail")
    .getByRole("list", { name: "Changed files" })
    .waitFor();
  await shoot(page, "git-history");
  await panel
    .getByTestId("commit-detail")
    .getByRole("button", { name: "Back" })
    .click();

  await tab("Branches");
  const compare = panel.getByRole("form", { name: "Compare branches" });
  await compare.getByLabel("Base reference").fill("main");
  await compare.getByLabel("Compared reference").fill("feature/rate-limits");
  await compare.getByRole("button", { name: /Compare$/ }).click();
  await panel
    .getByTestId("compare-summary")
    .filter({ hasText: "ahead" })
    .waitFor();
  await shoot(page, "git-compare");
  await panel
    .getByTestId("compare-detail")
    .getByRole("button", { name: "Back" })
    .click();

  await tab("Worktrees");
  await panel.getByTestId("worktrees-view").waitFor();
  await shoot(page, "git-worktrees");
  await page.getByRole("button", { name: /Hide the Git panel/ }).click();

  // Supervision: a busy session that prints nothing, a job that fails, a
  // session stopped by hand, one restarted, and output nobody has seen.
  await api(token, "PATCH", "/api/v1/preferences", {
    supervision: { silence_seconds: 30 },
  });
  await api(token, "POST", "/api/v1/agents", {
    id: "load-test",
    name: "Load test",
    command: fixture,
    args: ["spin", "1", "900"],
  });
  await api(token, "POST", "/api/v1/agents", {
    id: "migration",
    name: "Migration job",
    command: fixture,
    args: ["exit", "3"],
  });
  const load = await api(token, "POST", "/api/v1/sessions", {
    project_id: projects.api.id,
    worktree_id: limits.id,
    profile_id: "load-test",
    name: "Load test",
    cols: 100,
    rows: 30,
  });
  await start(projects.web, "migration", "Schema migration");
  await api(token, "POST", `/api/v1/sessions/${echo.id}/stop`);
  await api(token, "POST", `/api/v1/sessions/${build.id}/restart`);
  const views = page.getByRole("radiogroup", { name: "View" });
  await views.getByRole("radio", { name: "Supervision" }).click();
  const table = page.getByTestId("supervision-view");
  await table.waitFor();
  const row = (name) =>
    page.getByTestId("supervision-row").filter({ hasText: name });
  await row("Load test").click();
  const detail = page.getByTestId("supervision-detail");
  await detail.getByRole("img", { name: /CPU/ }).waitFor({ timeout: 30_000 });
  // Long enough for quiet sessions to pass the 30-second silence threshold
  // and for the CPU history to fill.
  await row("Release notes")
    .filter({ hasText: "No output" })
    .waitFor({ timeout: 60_000 });
  await sleep(4000);
  await shoot(page, "supervision");

  await views.getByRole("radio", { name: "Activity" }).click();
  await page.getByTestId("activity-event").first().waitFor();
  await shoot(page, "activity");

  await page.getByRole("button", { name: /^Notifications/ }).click();
  const center = page.getByRole("dialog", { name: "Notifications" });
  await center
    .getByTestId("notification")
    .filter({ hasText: "Schema migration" })
    .waitFor();
  await shoot(page, "notifications");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Supervision" }).click();
  await settings
    .getByRole("list", { name: "Notification rules" })
    .scrollIntoViewIfNeeded();
  await shoot(page, "notification-rules");
  await page.keyboard.press("Escape");

  await views.getByRole("radio", { name: "Supervision" }).click();
  await row("Rate limits").click();
  await detail.filter({ hasText: "Rate limits" }).waitFor();
  await detail.getByRole("button", { name: "Open terminal" }).click();
  await views
    .getByRole("radio", { name: "Terminals", checked: true })
    .waitFor();
  await sleep(windows ? 1500 : 500);
  await shoot(page, "supervision-open-terminal");
  await api(token, "POST", `/api/v1/sessions/${load.id}/stop`);

  // Integrations, tokens and portable profiles, as Settings shows them.
  await api(token, "POST", "/api/v1/agents", {
    id: "reviewer",
    name: "Claude Code (reviewer)",
    command: "claude",
    args: ["--model", "opus"],
    env: {
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: "16000",
      ANTHROPIC_API_KEY: "sk-demo-not-a-real-key",
    },
  });
  const tokenArgs = (name, scopes, project) => [
    "token",
    "create",
    "--name",
    name,
    ...scopes.flatMap((scope) => ["--scope", scope]),
    ...(project ? ["--project", project] : []),
    "--json",
  ];
  for (const args of [
    tokenArgs("Team dashboard", [
      "sessions:read",
      "events:read",
      "notifications:read",
    ]),
    tokenArgs("CI status", ["sessions:read", "events:read"], projects.api.id),
  ]) {
    const created = run(...args);
    if (created.status !== 0)
      throw new Error(`token create failed: ${created.stderr}`);
  }

  await page.getByRole("button", { name: "Settings" }).click();
  const section = (name) =>
    settings
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name })
      .click();
  await section("Integrations");
  await settings
    .getByLabel("Manifest file")
    .setInputFiles(join(root, "examples", "custom-adapter", "manifest.json"));
  const rows = settings.getByTestId("integration-row");
  await rows.filter({ hasText: "Example agent adapter" }).waitFor();
  const claude = rows
    .filter({ hasText: "Claude Code adapter" })
    .locator("button[aria-expanded]");
  await toastsGone(page);
  await claude.click();
  const details = settings.getByTestId("integration-details");
  await details.getByRole("button", { name: "Turn on…" }).click();
  const confirm = page.getByRole("dialog", {
    name: "Turn on Claude Code adapter?",
  });
  await confirm.waitFor();
  await shoot(page, "integration-enable");
  await confirm.getByRole("button", { name: "Turn on" }).click();
  await claude.getByText("On", { exact: true }).waitFor();
  await toastsGone(page);
  await claude.evaluate((row) => row.scrollIntoView({ block: "start" }));
  await shoot(page, "integration-enabled");
  await claude.click();
  await details.waitFor({ state: "hidden" });
  await shoot(page, "integrations");

  await section("API tokens");
  await settings.getByTestId("token-row").first().waitFor();
  await shoot(page, "tokens");
  await settings.getByRole("button", { name: "Create token" }).click();
  const create = page.getByRole("dialog", {
    name: "Create an integration token",
  });
  await create.getByRole("textbox", { name: "Name" }).fill("Status board");
  await create.getByRole("checkbox", { name: /notifications:read/ }).check();
  await shoot(page, "token-create");
  await create.getByRole("button", { name: "Cancel" }).click();

  await section("Agents");
  await settings
    .getByRole("button", { name: "Export Claude Code (reviewer)" })
    .click();
  const exported = page.getByRole("dialog", {
    name: "Export Claude Code (reviewer)",
  });
  await exported.getByLabel("File contents").waitFor();
  await shoot(page, "profile-export");
  await exported.getByRole("button", { name: "Cancel" }).click();
  const portable = join(home, "aider.agent-profile.json");
  writeFileSync(
    portable,
    `${JSON.stringify(
      {
        format_version: 1,
        name: "Aider (pair)",
        program: "aider",
        args: ["--no-auto-commits"],
        environment: { OPENAI_API_BASE: null, AIDER_DARK_MODE: "true" },
        adapter: null,
      },
      null,
      2,
    )}\n`,
  );
  await settings.getByRole("button", { name: "Import" }).click();
  const importing = page.getByRole("dialog", {
    name: "Import an agent profile",
  });
  await importing.getByLabel("Profile file").setInputFiles(portable);
  await importing.getByTestId("import-preview").waitFor();
  await shoot(page, "profile-import");
  await importing.getByRole("button", { name: "Cancel" }).click();

  await context.close();
} finally {
  await browser?.close();
  run("stop", "--yes");
  for (const folder of new Set([home, demo]))
    rmSync(folder, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 500,
    });
}
