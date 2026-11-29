#!/usr/bin/env node
// Drives the real interface in a real browser: signs in with the one-time link, imports a
// repository, adds a shell as a custom agent, starts it from the New session dialog, types
// commands into its terminal and checks their results, optionally starts a built-in agent from
// the same dialog, then stops everything and checks that no process is left.
//
// It prints outcomes only. The built-in agent is never answered and its screen is never printed.
//
//   node scripts/interface-check.mjs [--agent codex] [--channel msedge]
//
// AGENT_BRIDGE_BIN selects the binary (default: target/release, then target/debug). Without
// --channel, Playwright's own Chromium is used (npx playwright install chromium).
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
    agent: { type: "string" },
    channel: { type: "string" },
  },
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { chromium } = require("@playwright/test");
const { Terminal } = require("@xterm/headless");

const windows = process.platform === "win32";
const suffix = windows ? ".exe" : "";
const shell = windows
  ? {
      name: "Windows PowerShell",
      command: "powershell",
      args: ["-NoLogo", "-NoProfile"],
      prompt: /^PS .*> ?$/m,
      compute: "Write-Output ('agent' + '-bridge ' + (6 * 7))",
      location: "Get-Location | Select-Object -ExpandProperty Path",
    }
  : {
      name: "POSIX shell",
      command: "sh",
      args: [],
      prompt: /[$#] ?$/m,
      compute: "echo agent-bridge $((6 * 7))",
      location: "pwd -P",
    };

function binary() {
  if (process.env.AGENT_BRIDGE_BIN)
    return resolve(process.env.AGENT_BRIDGE_BIN);
  const targets = [process.env.CARGO_TARGET_DIR, join(root, "target")].filter(
    Boolean,
  );
  for (const profile of ["release", "debug"]) {
    for (const target of targets) {
      const candidate = join(target, profile, `agent-bridge${suffix}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    "no build of agent-bridge; run cargo build --release -p agent-bridge first",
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

const bridge = binary();
const port = await freePort();
const home = realpathSync.native(
  mkdtempSync(join(os.tmpdir(), "agent-bridge-interface-")),
);
const data = join(home, "data");
const repo = join(home, "interface-demo");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
const run = (...args) =>
  spawnSync(bridge, args, { env, encoding: "utf8", timeout: 60_000 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const report = (line) => console.log(line);

function git(args) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Agent Bridge Tests",
      "-c",
      "user.email=tests@agent-bridge.invalid",
      "-c",
      "init.defaultBranch=main",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: repo, stdio: "pipe" },
  );
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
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

// Attaches as a second, view-only client and rebuilds the screen in a headless xterm.js.
async function screen(token, id) {
  const terminal = new Terminal({
    cols: 200,
    rows: 60,
    allowProposedApi: true,
  });
  const writes = [];
  const write = (bytes) =>
    writes.push(new Promise((done) => terminal.write(bytes, done)));
  await new Promise((done, fail) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws/v1/sessions/${id}`,
      ["agent-bridge.v1", `auth.${token}`],
    );
    socket.binaryType = "arraybuffer";
    const timer = setTimeout(() => socket.close(), 500);
    socket.onerror = () => fail(new Error("terminal socket failed"));
    socket.onclose = () => {
      clearTimeout(timer);
      done();
    };
    socket.onmessage = (event) => {
      if (typeof event.data === "string") return;
      const view = new DataView(event.data);
      if (view.getUint8(0) === 2) {
        const cols = view.getUint16(9);
        const rows = view.getUint16(11);
        writes.push(
          new Promise((ready) =>
            terminal.write("", () => {
              terminal.reset();
              terminal.resize(cols, rows);
              ready();
            }),
          ),
        );
        write(new Uint8Array(event.data, 13));
      } else if (view.getUint8(0) === 1) {
        write(new Uint8Array(event.data, 9));
      }
    };
  });
  await Promise.all(writes);
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let index = 0; index < buffer.length; index++) {
    lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
  }
  const alternate = buffer.type === "alternate";
  terminal.dispose();
  return { lines, alternate };
}

async function until(what, check, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

let browser;
let failed = false;
try {
  mkdirSync(repo, { recursive: true });
  git(["init", "--quiet"]);
  writeFileSync(join(repo, "README.md"), "# interface-demo\n");
  git(["add", "."]);
  git(["commit", "--quiet", "-m", "Initial commit"]);

  const began = Date.now();
  const opened = run("--no-browser", "--port", String(port));
  if (opened.status !== 0)
    throw new Error(`agent-bridge failed: ${opened.stderr}${opened.stdout}`);
  const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(
    opened.stdout,
  )?.[1];
  if (!link) throw new Error(`no sign-in link in: ${opened.stdout}`);
  report(
    `agent-bridge --no-browser: started the daemon and printed a sign-in link in ${Date.now() - began} ms`,
  );

  browser = await chromium.launch(
    options.channel ? { channel: options.channel } : {},
  );
  const page = await (
    await browser.newContext({ viewport: { width: 1400, height: 900 } })
  ).newPage();
  const errors = [];
  page.on(
    "console",
    (message) => message.type() === "error" && errors.push(message.text()),
  );
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(link);
  await page.getByTestId("welcome").waitFor();
  const token = await page.evaluate(() =>
    window.localStorage.getItem("agent-bridge.token"),
  );
  report(
    `browser: ${options.channel ?? "chromium"} ${browser.version()}, signed in`,
  );

  await page.getByRole("button", { name: "Import repository" }).click();
  const importer = page.getByRole("dialog", {
    name: "Import a local repository",
  });
  await importer.getByLabel("Folder path").fill(repo);
  await importer.getByLabel("Folder path").press("Enter");
  await importer.getByRole("button", { name: "Import this folder" }).click();
  await importer.waitFor({ state: "hidden" });
  report("interface: imported the repository");

  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Agents" }).click();
  await settings.getByRole("button", { name: "Add agent" }).click();
  const editor = page.getByRole("dialog", { name: "Add an agent" });
  await editor.getByLabel("Name").fill(shell.name);
  await editor.getByLabel("Command").fill(shell.command);
  await editor.getByRole("button", { name: "Check" }).click();
  await editor.getByText("Found").waitFor();
  await editor.getByLabel("Arguments").fill(shell.args.join("\n"));
  await editor.getByRole("button", { name: "Add agent" }).click();
  await editor.waitFor({ state: "hidden" });
  await settings.getByRole("button", { name: "Done" }).click();
  report(
    `interface: added "${shell.name}" (${shell.command}) as a custom agent`,
  );

  async function startFromDialog(profile, name) {
    await page.getByRole("button", { name: "New session" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await dialog.getByText(profile, { exact: true }).click();
    await dialog.getByLabel("Session name (optional)").fill(name);
    await dialog.getByRole("button", { name: "Start session" }).click();
    await dialog.waitFor({ state: "hidden" });
    const id = await until(`the ${name} session`, async () => {
      const sessions = await api(token, "GET", "/api/v1/sessions");
      return (sessions.items ?? sessions).find(
        (session) => session.name === name,
      )?.id;
    });
    const terminal = page.locator(
      `[data-testid="terminal"][data-session="${id}"]`,
    );
    await until(
      `the ${name} terminal`,
      async () => (await terminal.getAttribute("data-phase")) === "live",
    );
    return {
      id,
      terminal,
      session: await api(token, "GET", `/api/v1/sessions/${id}`),
    };
  }

  const started = [];
  const shellRun = await startFromDialog(shell.name, "shell from the dialog");
  started.push([shell.name, shellRun]);
  report(
    `${shell.name}: ${shellRun.session.status}, pid ${shellRun.session.process_id}, ` +
      `working directory is the project: ${shellRun.session.cwd === repo}, ` +
      `browser pane in control: ${(await shellRun.terminal.getAttribute("data-controller")) === "true"}`,
  );
  await until("the shell prompt", async () =>
    shell.prompt.test((await screen(token, shellRun.id)).lines.join("\n")),
  );
  await shellRun.terminal.click();
  await page.keyboard.type(shell.compute);
  await page.keyboard.press("Enter");
  await until("the computed result", async () =>
    (await screen(token, shellRun.id)).lines.some(
      (line) => line.trim() === "agent-bridge 42",
    ),
  );
  report(
    `${shell.name}: a command typed in the browser printed its computed result`,
  );
  await page.keyboard.type(shell.location);
  await page.keyboard.press("Enter");
  await until("the working directory", async () =>
    (await screen(token, shellRun.id)).lines.some(
      (line) => line.trim() === repo,
    ),
  );
  report(`${shell.name}: printed the project folder as its working directory`);

  if (options.agent) {
    const presets = await api(token, "GET", "/api/v1/agents");
    const profile = (presets.items ?? presets).find(
      (item) => item.id === options.agent,
    );
    if (!profile) throw new Error(`no agent profile with id ${options.agent}`);
    const agentRun = await startFromDialog(
      profile.name,
      "agent from the dialog",
    );
    started.push([profile.name, agentRun]);
    const first = await until(`${profile.name}'s first screen`, async () => {
      const shown = await screen(token, agentRun.id);
      const drawn = shown.lines.filter((line) => line.trim()).length;
      return drawn > 0 ? { drawn, alternate: shown.alternate } : null;
    });
    report(
      `${profile.name}: ${agentRun.session.status}, pid ${agentRun.session.process_id}, ` +
        `drew ${first.drawn} non-blank lines (alternate screen: ${first.alternate}); not answered`,
    );
  }

  for (const [label, { id, session }] of started.reverse()) {
    await api(token, "POST", `/api/v1/sessions/${id}/stop`);
    const stopped = await until(`${label} to stop`, async () => {
      const now = await api(token, "GET", `/api/v1/sessions/${id}`);
      return now.status !== "running" && now.status !== "stopping" ? now : null;
    });
    const left = alive(session.process_id);
    if (left) failed = true;
    report(
      `${label}: stopped, status ${stopped.status}, process still alive: ${left}`,
    );
  }
  if (errors.length > 0) failed = true;
  report(`page errors: ${errors.length === 0 ? "none" : errors.join(" | ")}`);
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser?.close();
  report(`agent-bridge stop --yes: exit ${run("stop", "--yes").status}`);
  rmSync(home, { recursive: true, force: true });
}
report(failed ? "FAILED" : "PASSED");
process.exitCode = failed ? 1 : 0;
