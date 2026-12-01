#!/usr/bin/env node
// Drives the real interface in a real browser: signs in with the one-time link, imports a
// repository, adds a shell as a custom agent, starts it from the New session dialog, types
// commands into its terminal and checks their results, interrupts a long command with Ctrl+C,
// edits a file in Vim (when installed) through the alternate screen, optionally starts a
// built-in agent from the same dialog, then stops everything and checks that no process is left.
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
  readFileSync,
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
      prompt: /^PS .*>/,
      compute: "Write-Output ('agent' + '-bridge ' + (6 * 7))",
      location: "Get-Location | Select-Object -ExpandProperty Path",
      long: "Start-Sleep -Seconds 300",
      after: "Write-Output ('interrupted' + ' ok')",
      // Prints a + b; the typed line itself never contains the result.
      join: (a, b) => `Write-Output ('${a}' + '${b}')`,
    }
  : {
      name: "POSIX shell",
      command: "sh",
      args: [],
      prompt: /^\S*[$#]( |$)/,
      compute: "echo agent-bridge $((6 * 7))",
      location: "pwd -P",
      long: "sleep 300",
      after: "echo interrupted' 'ok",
      join: (a, b) => `echo ${a}''${b}`,
    };

// Vim from Git for Windows on Windows, from PATH elsewhere.
function findVim() {
  if (windows) {
    const exec = spawnSync("git", ["--exec-path"], {
      encoding: "utf8",
    }).stdout?.trim();
    const candidate = exec
      ? resolve(exec, "..", "..", "..", "usr", "bin", "vim.exe")
      : "";
    return candidate && existsSync(candidate) ? candidate : null;
  }
  const found = spawnSync("sh", ["-c", "command -v vim"], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : null;
}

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
  let received = 0;
  let size = null;
  const write = (bytes) => {
    received += bytes.length;
    writes.push(new Promise((done) => terminal.write(bytes, done)));
  };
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
        size = `${cols}x${rows}`;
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
  // Logical lines: a row that continues the previous one (soft wrap in a narrow terminal) is joined to it.
  for (let index = 0; index < buffer.length; index++) {
    const row = buffer.getLine(index);
    const text = row?.translateToString(true) ?? "";
    if (row?.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  const alternate = buffer.type === "alternate";
  terminal.dispose();
  return { lines, alternate, received, size };
}

// Printed when a step in the check's own shell or editor fails. That screen only holds what this script
// typed, so it is safe to show; an agent's screen is never printed.
async function diagnose(token, id, pid) {
  const shown = await screen(token, id).catch(() => null);
  if (shown) {
    console.log(
      `shell screen (${shown.received} bytes received, alternate: ${shown.alternate}):`,
    );
    for (const line of shown.lines.filter((text) => text.trim()))
      console.log(`  | ${line}`);
  }
  if (process.platform === "linux" && pid) {
    const ps = spawnSync(
      "ps",
      [
        "-o",
        "pid,ppid,pgid,sid,tpgid,stat,tty,wchan:20,args",
        "--sid",
        String(pid),
      ],
      {
        encoding: "utf8",
      },
    );
    console.log(`processes in the shell's session:\n${ps.stdout}${ps.stderr}`);
  }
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
  // Set while a step deliberately makes a request fail; the browser logs those responses.
  let expectingRefusal = false;
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (expectingRefusal && /status of 4\d\d/.test(message.text())) return;
    errors.push(message.text());
  });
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
  // A folder that is not a repository is refused with an explanation, and the dialog stays open.
  const plain = join(home, "plain-folder");
  mkdirSync(plain);
  expectingRefusal = true;
  await importer.getByLabel("Folder path").fill(plain);
  await importer.getByLabel("Folder path").press("Enter");
  await importer.getByRole("button", { name: "Import this folder" }).click();
  await importer.getByText("not a Git working tree").waitFor();
  expectingRefusal = false;
  report(
    "interface: a folder that is not a Git repository was refused with an explanation",
  );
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
  await editor.getByLabel("Command").fill("agent-bridge-missing-cli");
  await editor.getByRole("button", { name: "Check" }).click();
  await editor
    .getByText(/not found/i)
    .first()
    .waitFor();
  report(
    "interface: checking a command that does not exist reports it as not found",
  );
  await editor.getByLabel("Command").fill(shell.command);
  await editor.getByRole("button", { name: "Check" }).click();
  await editor.getByText(/not found/i).waitFor({ state: "hidden" });
  await editor.getByText("Found").waitFor();
  await editor.getByLabel("Arguments").fill(shell.args.join("\n"));
  await editor.getByRole("button", { name: "Add agent" }).click();
  await editor.waitFor({ state: "hidden" });
  await settings.getByRole("button", { name: "Done" }).click();
  report(
    `interface: added "${shell.name}" (${shell.command}) as a custom agent`,
  );

  async function startFromDialog(profile, name, opener) {
    await (
      opener ?? page.getByRole("button", { name: "New session" }).first()
    ).click();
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

  // A profile whose program has disappeared: the New session dialog says so and will not start it.
  await api(token, "POST", "/api/v1/agents", {
    id: "interface-check-missing",
    name: "Missing program (interface check)",
    command: "agent-bridge-missing-cli",
  });
  await page.getByRole("button", { name: "New session" }).first().click();
  const newSession = page.getByRole("dialog", { name: "New session" });
  await newSession
    .getByText("Missing program (interface check)", { exact: true })
    .click();
  await newSession.getByText(/agent-bridge-missing-cli.*not found/i).waitFor();
  const startDisabled = await newSession
    .getByRole("button", { name: "Start session" })
    .isDisabled();
  if (!startDisabled) failed = true;
  await newSession.getByRole("button", { name: "Cancel" }).click();
  await newSession.waitFor({ state: "hidden" });
  report(
    `interface: the New session dialog reports a profile whose program is missing as not found; Start disabled: ${startDisabled}`,
  );

  const started = [];
  const shellRun = await startFromDialog(shell.name, "shell from the dialog");
  started.push([shell.name, shellRun]);
  report(
    `${shell.name}: ${shellRun.session.status}, pid ${shellRun.session.process_id}, ` +
      `working directory is the project: ${shellRun.session.cwd === repo}, ` +
      `browser view in control: ${(await shellRun.terminal.getAttribute("data-controller")) === "true"}`,
  );
  const prompts = async () =>
    (await screen(token, shellRun.id)).lines.filter((line) =>
      shell.prompt.test(line),
    ).length;
  const useShell = async () => {
    await until("the shell prompt", async () => (await prompts()) > 0);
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
    report(
      `${shell.name}: printed the project folder as its working directory`,
    );

    await page.keyboard.type(shell.long);
    await page.keyboard.press("Enter");
    await sleep(1500);
    const before = await prompts();
    await page.keyboard.press("Control+c");
    // Like a person, wait for the next prompt: shells discard keys typed while they handle Ctrl+C.
    await until(
      "a new prompt after Ctrl+C",
      async () => (await prompts()) > before,
      20_000,
    );
    await page.keyboard.type(shell.after);
    await page.keyboard.press("Enter");
    await until(
      "the shell to answer after Ctrl+C",
      async () =>
        (await screen(token, shellRun.id)).lines.some(
          (line) => line.trim() === "interrupted ok",
        ),
      20_000,
    );
    const afterInterrupt = await api(
      token,
      "GET",
      `/api/v1/sessions/${shellRun.id}`,
    );
    if (afterInterrupt.status !== "running")
      throw new Error("Ctrl+C ended the shell");
    report(
      `${shell.name}: Ctrl+C from the browser interrupted a 300-second command; the shell kept running and answered`,
    );
  };
  await useShell().catch(async (error) => {
    await diagnose(token, shellRun.id, shellRun.session.process_id);
    throw error;
  });

  const vim = findVim();
  if (!vim) {
    report("vim: not found, full-screen editing step skipped");
  } else {
    await api(token, "POST", "/api/v1/agents", {
      id: "interface-check-vim",
      name: "Vim (interface check)",
      command: vim,
      // No vimrc, no viminfo and no swap file: nothing outside the project is read or written.
      args: ["-u", "NONE", "-i", "NONE", "-N", "-n", "note.txt"],
    });
    // Vim starts at the size of the group it opens in, so the group never resizes it. On Windows,
    // programs built on MSYS2 (Git's Vim and bash) can drop the first key typed after a resize
    // (see platform-support.md); the dialog, already used for the shell, starts sessions at a
    // default size that the group then fits.
    const groupSize = (await screen(token, shellRun.id)).size;
    const [cols, rows] = groupSize.split("x").map(Number);
    const created = await api(token, "POST", "/api/v1/sessions", {
      project_id: shellRun.session.project_id,
      profile_id: "interface-check-vim",
      name: "vim",
      cols,
      rows,
    });
    await page
      .getByRole("complementary", { name: "Projects" })
      .getByTestId("session-item")
      .filter({ hasText: "vim" })
      .click();
    const vimRun = {
      id: created.id,
      session: created,
      terminal: page.locator(
        `[data-testid="terminal"][data-session="${created.id}"]`,
      ),
    };
    await until(
      "the vim terminal",
      async () => (await vimRun.terminal.getAttribute("data-phase")) === "live",
    );
    const vimShows = (pattern) => async () => {
      const shown = await screen(token, vimRun.id);
      return shown.alternate && shown.lines.some((line) => pattern.test(line));
    };
    // Like a person, wait for Vim's screen and for each mode change.
    let resized = false;
    const useVim = async () => {
      await until("vim's screen", async () => {
        const shown = await screen(token, vimRun.id);
        if (shown.size !== groupSize) resized = true;
        return (
          shown.alternate && shown.lines.some((line) => line.startsWith("~"))
        );
      });
      await vimRun.terminal.click();
      await page.keyboard.press("i");
      await until("vim's insert mode", vimShows(/-- INSERT --/));
      await page.keyboard.type("Typed in vim from the browser");
      await page.keyboard.press("Escape");
      await until(
        "vim's normal mode",
        async () => !(await vimShows(/-- INSERT --/)()),
      );
    };
    // Vim's screen only holds the check's own file, so it is safe to print.
    await useVim().catch(async (error) => {
      await diagnose(token, vimRun.id, vimRun.session.process_id);
      throw error;
    });
    await page.keyboard.type(":wq");
    await page.keyboard.press("Enter");
    const ended = await until("vim to exit", async () => {
      const now = await api(token, "GET", `/api/v1/sessions/${vimRun.id}`);
      return now.status === "exited" ? now : null;
    });
    const saved = readFileSync(join(repo, "note.txt"), "utf8");
    const finalScreen = await screen(token, vimRun.id);
    const restored = !finalScreen.alternate;
    if (finalScreen.size !== groupSize) resized = true;
    const ok =
      saved === "Typed in vim from the browser\n" &&
      ended.exit_code === 0 &&
      restored &&
      !resized;
    if (!ok) failed = true;
    report(
      `vim: opened from the sidebar at the group's size (${groupSize}, kept: ${!resized}) on the alternate screen; ` +
        `insert mode, Escape and :wq typed in the browser ` +
        `saved the file (${saved === "Typed in vim from the browser\n" ? "content as typed" : `unexpected content ${JSON.stringify(saved)}`}), ` +
        `exit code ${ended.exit_code}, back on the main screen: ${restored}, ` +
        `process still alive: ${alive(vimRun.session.process_id)}`,
    );
  }

  // Quad: the first shell in group 1, three more started from the empty groups' own buttons.
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: "shell from the dialog" })
    .click();
  await page.getByRole("radio", { name: "Quad layout" }).click();
  const groups = page.getByTestId("group");
  await until("four groups", async () => (await groups.count()) === 4);
  const quad = [shellRun];
  for (let index = 1; index < 4; index++) {
    const run = await startFromDialog(
      shell.name,
      `quad group ${index + 1}`,
      groups.nth(index).getByRole("button", { name: "New session" }),
    );
    started.push([`${shell.name} (group ${index + 1})`, run]);
    quad.push(run);
  }
  for (const [index, run] of quad.entries()) {
    const shown = await groups
      .nth(index)
      .getByTestId("terminal")
      .getAttribute("data-session");
    if (shown !== run.id)
      throw new Error(`group ${index + 1} shows another session`);
    await until(`a prompt in group ${index + 1}`, async () =>
      (await screen(token, run.id)).lines.some((line) =>
        shell.prompt.test(line),
      ),
    );
  }
  for (const [index, run] of quad.entries()) {
    await run.terminal.click();
    await page.keyboard.type(shell.join("quad-pane-", String(index + 1)));
    await page.keyboard.press("Enter");
  }
  for (const [index, run] of quad.entries()) {
    const own = `quad-pane-${index + 1}`;
    const lines = await until(`the result in group ${index + 1}`, async () => {
      const shown = await screen(token, run.id);
      return shown.lines.some((line) => line.trim() === own)
        ? shown.lines
        : null;
    });
    const foreign = lines.filter(
      (line) => /^quad-pane-\d$/.test(line.trim()) && line.trim() !== own,
    );
    if (foreign.length > 0)
      throw new Error(`group ${index + 1} shows another group's output`);
  }
  report(
    "Quad layout: three more shells started from the empty groups' New session buttons; " +
      "each of the four live groups took its own typed command and showed only its own result",
  );

  // Paste: the browser's paste event on the terminal, as Ctrl+V or the context menu raise it.
  const pasteTarget = quad[1];
  await pasteTarget.terminal.click();
  await page.evaluate(
    ({ id, text }) => {
      const textarea = document.querySelector(
        `[data-testid="terminal"][data-session="${id}"] textarea`,
      );
      const data = new DataTransfer();
      data.setData("text/plain", text);
      textarea.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { id: pasteTarget.id, text: `${shell.join("pasted-", "text")}\n` },
  );
  await until("the pasted command's result", async () =>
    (await screen(token, pasteTarget.id)).lines.some(
      (line) => line.trim() === "pasted-text",
    ),
  );
  report(`${shell.name}: a command pasted into the terminal ran`);

  // Ctrl+D ends a POSIX shell at an empty prompt; PowerShell has no such key.
  if (!windows) {
    const last = quad[3];
    await last.terminal.click();
    await page.keyboard.press("Control+d");
    const ended = await until("the shell to exit after Ctrl+D", async () => {
      const now = await api(token, "GET", `/api/v1/sessions/${last.id}`);
      return now.status === "exited" ? now : null;
    });
    started.splice(
      started.findIndex(([, run]) => run === last),
      1,
    );
    if (ended.exit_code !== 0) failed = true;
    report(
      `${shell.name}: Ctrl+D at the prompt ended the shell with exit code ${ended.exit_code}`,
    );
  }

  // Renaming from the sidebar menu changes the name, not the process.
  const sidebar = page.getByRole("complementary", { name: "Projects" });
  await sidebar
    .getByRole("button", { name: "shell from the dialog actions" })
    .click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename session" });
  await rename.getByLabel("Name").fill("renamed shell 漢字");
  await rename.getByRole("button", { name: "Save" }).click();
  await rename.waitFor({ state: "hidden" });
  await sidebar
    .getByTestId("session-item")
    .filter({ hasText: "renamed shell 漢字" })
    .waitFor();
  const renamed = await api(token, "GET", `/api/v1/sessions/${shellRun.id}`);
  const sameProcess =
    renamed.name === "renamed shell 漢字" &&
    renamed.status === "running" &&
    renamed.process_id === shellRun.session.process_id;
  if (!sameProcess) failed = true;
  report(
    `interface: renamed a running session from the sidebar menu; same process still running: ${sameProcess}`,
  );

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
