#!/usr/bin/env node
// Runs one built-in agent through the interface in a real browser, as a person would: the agent
// picker, a session in a project, keys, a smaller window, the browser closed and opened again,
// supervision, a second session in a working tree of its own, and stopping both (step 11 of the
// v1.0.0-rc.2 qualification). Only arrow keys, one letter and Backspace are typed: no key confirms
// anything, so the agent's own questions (workspace trust, sign-in) stay unanswered and nothing
// is sent to a model.
//
//   node scripts/agent-browser-check.mjs --work <empty folder> [--agent antigravity]
//     [--out report.json] [--shots <folder>] [--channel msedge] [--settle 10]
//
// The repository, the working tree and the data folder are made in the work folder, whose path
// the agent may show: use a short neutral one (C:\ab-agy, /tmp/ab-agy).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    agent: { type: "string", default: "antigravity" },
    work: { type: "string" },
    out: { type: "string" },
    shots: { type: "string" },
    channel: { type: "string" },
    settle: { type: "string", default: "10" },
  },
});
if (!options.work) {
  console.error(
    "usage: node scripts/agent-browser-check.mjs --work <empty folder> [--agent id]",
  );
  process.exit(2);
}
const work = resolve(options.work);
mkdirSync(work, { recursive: true });
if (readdirSync(work).length > 0) throw new Error(`${work} is not empty`);
const SETTLE_MS = Number(options.settle) * 1000;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { chromium } = require("@playwright/test");
const suffix = process.platform === "win32" ? ".exe" : "";

function binary(name, override) {
  if (process.env[override]) return process.env[override];
  for (const target of [
    process.env.CARGO_TARGET_DIR,
    join(root, "target"),
  ].filter(Boolean)) {
    for (const profile of ["release", "debug"]) {
      const candidate = join(target, profile, `${name}${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`no build of ${name}; run cargo build --release first`);
}

const bridge = binary("agent-bridge", "AGENT_BRIDGE_BIN");
const data = join(work, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
for (const name of Object.keys(env)) {
  if (name === "CLAUDECODE" || name.startsWith("CLAUDE_CODE_"))
    delete env[name];
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const userHome = os.homedir();
const redact = (value) =>
  typeof value === "string"
    ? value.split(work).join("<work>").split(userHome).join("~")
    : value;

function cli(...args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`agent-bridge ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

const port = await new Promise((done, fail) => {
  const server = createServer();
  server.once("error", fail);
  server.listen(0, "127.0.0.1", () => {
    const { port: free } = server.address();
    server.close(() => done(free));
  });
});

async function api(token, method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  return text && response.headers.get("content-type")?.includes("json")
    ? JSON.parse(text)
    : text;
}

function repository() {
  const repo = join(work, "repo");
  mkdirSync(repo);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Agent Bridge Checks",
        "-c",
        "user.email=checks@agent-bridge.invalid",
        "-c",
        "init.defaultBranch=main",
        "-c",
        "commit.gpgsign=false",
        "-C",
        repo,
        ...args,
      ],
      { stdio: "pipe" },
    );
  git("init", "--quiet");
  writeFileSync(join(repo, "README.md"), "Agent Bridge browser check\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  return repo;
}

const samePath = (left, right) => {
  const clean = (path) => path.replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32"
    ? clean(left).toLowerCase() === clean(right).toLowerCase()
    : clean(left) === clean(right);
};

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const screen = (token, id) =>
  api(token, "GET", `/api/v1/sessions/${id}/export?format=text&scope=visible`);

// Waits until the screen has not changed for a second, at most 15 seconds.
async function settled(token, id) {
  let last = await screen(token, id);
  let since = Date.now();
  const started = Date.now();
  while (Date.now() - started < 15_000) {
    await sleep(250);
    const current = await screen(token, id);
    if (current !== last) {
      last = current;
      since = Date.now();
    } else if (Date.now() - since >= 1000) break;
  }
  return last;
}

// Arrow keys first, as an agent's menus move with them; a letter and Backspace when they change
// nothing.
async function keysChangeTheScreen(page, token, id) {
  const before = await settled(token, id);
  await page.keyboard.press("ArrowDown");
  const moved = await settled(token, id);
  await page.keyboard.press("ArrowUp");
  const back = await settled(token, id);
  if (moved !== before)
    return { key: "ArrowDown", changed: true, restored: back === before };
  await page.keyboard.press("x");
  const typed = await settled(token, id);
  await page.keyboard.press("Backspace");
  const erased = await settled(token, id);
  return { key: "x", changed: typed !== before, restored: erased === before };
}

async function signIn(browser) {
  const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(
    cli("--no-browser", "--port", String(port)),
  )?.[1];
  if (!link) throw new Error("no sign-in link");
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    colorScheme: "dark",
  });
  const page = await context.newPage();
  await page.goto(link);
  await page.getByRole("complementary", { name: "Projects" }).waitFor();
  const token = await page.evaluate(() =>
    window.localStorage.getItem("agent-bridge.token"),
  );
  return { context, page, token };
}

async function openTerminal(page, name) {
  await page
    .getByTestId("session-item")
    .filter({ hasText: name })
    .first()
    .click();
  const view = page.getByTestId("terminal");
  await view.waitFor();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="terminal"]')
        ?.getAttribute("data-phase") === "live",
  );
  await view.click();
  return view.getAttribute("data-session");
}

async function main() {
  const report = {
    machine: { os: `${os.type()} ${os.release()}`, arch: process.arch },
    agent: options.agent,
  };
  cli("start", "--port", String(port));
  const repo = repository();
  const browser = await chromium.launch({ channel: options.channel });
  try {
    let { context, page, token } = await signIn(browser);
    const status = await api(token, "GET", "/api/v1/status");
    report.agentBridge = status.version;
    const profile = await api(token, "GET", `/api/v1/agents/${options.agent}`);
    report.profile = {
      command: profile.command,
      args: profile.args,
      environment: Object.keys(profile.env),
      adapter: profile.adapter,
      availability: profile.availability.status,
      resolved: redact(profile.availability.path),
    };
    if (profile.availability.kind === "native") {
      const version = spawnSync(profile.availability.path, ["--version"], {
        encoding: "utf8",
        timeout: 30_000,
      });
      report.agentVersion = version.stdout.trim().split(/\r?\n/)[0] || null;
    }
    const project = await api(token, "POST", "/api/v1/projects", {
      path: repo,
    });
    let operation = await api(
      token,
      "POST",
      `/api/v1/projects/${project.id}/worktrees`,
      {
        mode: "new_branch",
        branch: "agents/second",
        path: join(work, "repo-second"),
      },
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
      throw new Error(`the working tree failed: ${operation.error}`);
    const tree = await api(
      token,
      "GET",
      `/api/v1/worktrees/${operation.worktree_id}`,
    );

    await page
      .getByRole("button", { name: `New session in ${project.name}`, exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    const choice = dialog.locator("label").filter({ hasText: profile.name });
    await choice.click();
    report.picker = {
      agents: await dialog
        .locator('input[name="agent"]')
        .evaluateAll((inputs) => inputs.map((input) => input.value)),
      selected: await choice.locator('input[name="agent"]').isChecked(),
    };
    if (options.shots) {
      mkdirSync(options.shots, { recursive: true });
      // The agent picker only: the line under it shows where the program was
      // found, a path in the user's home folder.
      await dialog.locator("fieldset").screenshot({
        path: join(options.shots, `new-session-${options.agent}.png`),
      });
    }
    await dialog
      .getByLabel("Session name (optional)")
      .fill(`${profile.name} main`);
    await dialog.getByRole("button", { name: "Start session" }).click();
    await dialog.waitFor({ state: "hidden" });
    const firstId = await openTerminal(page, `${profile.name} main`);
    const first = await api(token, "GET", `/api/v1/sessions/${firstId}`);
    report.first = {
      status: first.status,
      error: redact(first.error),
      inProjectFolder: samePath(first.cwd, repo),
      launched: {
        command: first.launch_configuration.command,
        args: first.launch_configuration.args,
      },
    };
    if (first.status !== "running") return report;
    await sleep(SETTLE_MS);
    const shown = await settled(token, firstId);
    report.first.screenLines = shown
      .split("\n")
      .filter((line) => line.trim()).length;
    if (options.shots)
      await page.screenshot({
        path: join(options.shots, `${options.agent}-terminal.png`),
      });
    report.first.keys = await keysChangeTheScreen(page, token, firstId);

    await page.setViewportSize({ width: 1000, height: 650 });
    await sleep(1500);
    const smaller = await api(token, "GET", `/api/v1/sessions/${firstId}`);
    report.first.resized = {
      from: "1400x900 window",
      to: `${smaller.live.cols}x${smaller.live.rows}`,
      smaller:
        smaller.live.cols < first.live.cols ||
        smaller.live.rows < first.live.rows,
      sameProcess: smaller.process_id === first.process_id,
    };

    const beforeClosing = await settled(token, firstId);
    await context.close();
    await sleep(3000);
    const closed = await api(token, "GET", `/api/v1/sessions/${firstId}`);
    ({ context, page, token } = await signIn(browser));
    await openTerminal(page, `${profile.name} main`);
    await sleep(1500);
    const reopened = await api(token, "GET", `/api/v1/sessions/${firstId}`);
    report.first.browserClosed = {
      runningWithoutBrowser:
        closed.status === "running" && closed.live?.clients === 0,
      sameProcess:
        closed.process_id === first.process_id &&
        reopened.process_id === first.process_id,
      screenBack:
        (await settled(token, firstId)).trim() !== "" &&
        beforeClosing.trim() !== "",
      keysAfterReopening: await keysChangeTheScreen(page, token, firstId),
    };

    const overview = await api(token, "GET", "/api/v1/supervision");
    const row = overview.sessions.find((item) => item.session_id === firstId);
    report.first.supervision = {
      status: row.status,
      agentState: row.agent_state,
      run: row.execution?.number ?? null,
      program: row.execution?.program ?? null,
      reading: row.resources.reading,
      cpuPercent: row.resources.cpu_percent,
      memoryMiB:
        row.resources.memory_bytes === null
          ? null
          : Math.round(row.resources.memory_bytes / 1024 ** 2),
      processes: row.resources.processes,
    };

    const second = await api(token, "POST", "/api/v1/sessions", {
      project_id: project.id,
      worktree_id: tree.id,
      profile_id: options.agent,
      name: `${profile.name} second`,
      cols: 120,
      rows: 32,
    });
    report.second = {
      status: second.status,
      inWorktree:
        second.worktree_id === tree.id && samePath(second.cwd, tree.path),
      otherProcess: second.process_id !== first.process_id,
    };
    await sleep(SETTLE_MS);
    const firstBefore = await settled(token, firstId);
    await openTerminal(page, `${profile.name} second`);
    report.second.keys = await keysChangeTheScreen(page, token, second.id);
    report.second.firstUntouched =
      (await settled(token, firstId)) === firstBefore;
    const removal = await api(
      token,
      "GET",
      `/api/v1/worktrees/${tree.id}/removal`,
    );
    report.second.worktreeProtected =
      !removal.allowed &&
      removal.blockers.some((b) => b.code === "active_sessions");

    for (const [name, session] of [
      ["first", first],
      ["second", second],
    ]) {
      const stopped = await api(
        token,
        "POST",
        `/api/v1/sessions/${session.id}/stop`,
      );
      await sleep(500);
      report[name].stopped = {
        status: stopped.status,
        processLeft: alive(session.process_id),
      };
    }
    const runs = await api(
      token,
      "GET",
      `/api/v1/supervision/sessions/${firstId}/executions`,
    );
    report.first.runs = runs.map((run) => ({
      number: run.number,
      state: run.state,
      stopReason: run.stop_reason,
    }));
    await context.close();
  } finally {
    await browser.close();
  }
  return report;
}

try {
  const report = await main();
  const text = `${JSON.stringify(report, null, 2)}\n`;
  console.log(text);
  if (options.out) writeFileSync(options.out, text);
} finally {
  spawnSync(bridge, ["stop", "--yes"], { env });
}
