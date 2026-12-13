#!/usr/bin/env node
// Native Safari (FQ-Q07 of the final qualification): the web interface in Safari itself, driven by
// Apple's safaridriver over WebDriver, against a published Agent Bridge binary. Playwright's WebKit is
// not Safari; this is.
//
//   AGENT_BRIDGE_BIN=<agent-bridge> BRIDGE_FIXTURE_BIN=<bridge-fixture> \
//     node scripts/safari-check.mjs --work <empty folder> --out <file.json> [--driver http://127.0.0.1:4444]
//
// safaridriver must be enabled (`sudo safaridriver --enable`) and listening (`safaridriver -p 4444`).
// What is checked: signing in with the launch link; a session started by the test program shown and
// live; text typed in Safari reaching the program and its answer coming back; the renderer Safari gets;
// a window resize reaching the program; the page left and opened again with the terminal rebuilt;
// a second session; script errors on the page. Each step is recorded; the first failure ends the run.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "web", "package.json"));
const { Terminal } = require("@xterm/headless");

const { values: options } = parseArgs({
  options: {
    work: { type: "string" },
    out: { type: "string" },
    driver: { type: "string", default: "http://127.0.0.1:4444" },
  },
});
if (!options.work || !options.out) throw new Error("--work and --out are required");
const bridge = process.env.AGENT_BRIDGE_BIN;
const fixture = process.env.BRIDGE_FIXTURE_BIN;
if (!bridge || !fixture) throw new Error("AGENT_BRIDGE_BIN and BRIDGE_FIXTURE_BIN are required");

const work = resolve(options.work);
mkdirSync(work, { recursive: true });
const env = { ...process.env, AGENT_BRIDGE_HOME: join(work, "data") };
delete env.AGENT_BRIDGE_PORT;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const ENTER = "\uE007";

function cli(...args) {
  const result = spawnSync(bridge, args, { env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`agent-bridge ${args.join(" ")}: ${result.stderr}`);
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
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  return text && response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text;
}

// The session's screen as the daemon rebuilds it for a client that attaches (view only).
async function screen(token, id) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${id}`, ["agent-bridge.v1", `auth.${token}`]);
  socket.binaryType = "arraybuffer";
  const terminal = new Terminal({ cols: 200, rows: 60, allowProposedApi: true });
  const writes = [];
  const write = (data) => writes.push(new Promise((done) => terminal.write(data, done)));
  await new Promise((done) => {
    socket.onopen = () => setTimeout(() => socket.close(), 500);
    socket.onmessage = (event) => {
      if (typeof event.data === "string") return;
      const bytes = new DataView(event.data);
      const type = bytes.getUint8(0);
      if (type === 2) write(new Uint8Array(event.data, 13));
      else if (type === 1) write(new Uint8Array(event.data, 9));
    };
    socket.onclose = () => done();
    socket.onerror = () => done();
  });
  await Promise.all(writes);
  const buffer = terminal.buffer.active;
  const lines = [];
  for (let row = 0; row < buffer.length; row++) lines.push(buffer.getLine(row)?.translateToString(true) ?? "");
  terminal.dispose();
  return lines.join("\n");
}

async function until(what, check, ms = 20_000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(300);
  }
  throw new Error(`${what}: not within ${ms / 1000} s`);
}

// A small WebDriver client: the W3C protocol safaridriver speaks.
let sessionUrl = null;
let sizes = null;
async function webdriver(method, path, body) {
  const response = await fetch(`${sessionUrl ?? options.driver}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`WebDriver ${method} ${path}: ${answer.value?.error}: ${answer.value?.message}`);
  return answer.value;
}
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const run = (script, ...args) => webdriver("POST", "/execute/sync", { script, args });
// Elements are looked up by a script in the page, which returns them as WebDriver references (the
// first runs read the references under a mistyped key and so found none).
const find = async (css) => {
  const element = await run("return document.querySelector(arguments[0]);", css);
  return element?.[ELEMENT] ?? null;
};
const click = (element) => webdriver("POST", `/element/${element}/click`, {});
// Keys pressed into whatever has the focus, as a person types: the terminal's input element is
// kept out of sight, so it is focused by clicking the terminal rather than addressed directly.
const typeKeys = (text) =>
  webdriver("POST", "/actions", {
    actions: [{ type: "key", id: "keyboard", actions: [...text].flatMap((key) => [{ type: "keyDown", value: key }, { type: "keyUp", value: key }]) }],
  });
const attribute = (css, name) => run("const e = document.querySelector(arguments[0]); return e ? e.getAttribute(arguments[1]) : null;", css, name);

// Errors a page throws or rejects without catching, from the moment this is installed.
const WATCH = `
  if (!window.__qualification) {
    window.__qualification = [];
    window.addEventListener("error", (event) => window.__qualification.push(String(event.message)));
    window.addEventListener("unhandledrejection", (event) => window.__qualification.push(String(event.reason)));
  }`;

const report = { machine: { os: `${os.type()} ${os.release()}`, arch: process.arch }, steps: {} };
const step = (name, value) => {
  report.steps[name] = value;
  console.log(`${name}: ${JSON.stringify(value)}`);
};

async function openSession(token, id, name) {
  const item = await until(`the session "${name}" in the list`, () =>
    run(
      `const items = [...document.querySelectorAll('[data-testid="session-item"]')];
       const item = items.find((element) => element.textContent.includes(arguments[0]));
       if (item) item.setAttribute("data-qualification", arguments[0]);
       return Boolean(item);`,
      name,
    ),
  );
  if (item) await click(await find(`[data-qualification="${name}"]`));
  const terminal = `[data-testid="terminal"][data-session="${id}"]`;
  await until("the terminal live", async () => (await attribute(terminal, "data-phase")) === "live");
  return terminal;
}

async function typeLine(token, id, terminal, text) {
  await click(await find(terminal));
  const focused = await run("return document.activeElement?.tagName === 'TEXTAREA' && document.querySelector(arguments[0]).contains(document.activeElement);", terminal);
  if (!focused) throw new Error("clicking the terminal did not give it the keyboard");
  await typeKeys(`${text}${ENTER}`);
  await until(`"LINE ${text}" from the program`, async () => (await screen(token, id)).includes(`LINE ${text}`));
  const renderer = await attribute(terminal, "data-renderer");
  // With the DOM renderer the page holds the text itself; WebGL draws it into a canvas.
  const shown =
    renderer === "webgl"
      ? await run("return [...document.querySelector(arguments[0]).querySelectorAll('canvas')].some((c) => c.width > 0 && c.height > 0);", terminal)
      : await until(`"LINE ${text}" on the page`, () => run("return document.querySelector(arguments[0]).textContent.includes(arguments[1]);", terminal, `LINE ${text}`), 10_000).catch(() => false);
  return { renderer, reachedTheProgram: true, shownOnThePage: shown };
}

async function main() {
  cli("start", "--port", String(port));
  const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(cli("--no-browser", "--port", String(port)))?.[1];
  if (!link) throw new Error("no sign-in link");
  report.agentBridge = cli("--version").trim();

  const created = await webdriver("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari" } } });
  sessionUrl = `${options.driver}/session/${created.sessionId}`;
  step("safari", { browserName: created.capabilities.browserName, browserVersion: created.capabilities.browserVersion, platform: created.capabilities.platformName });
  await webdriver("POST", "/window/rect", { width: 1400, height: 900 });

  await webdriver("POST", "/url", { url: link });
  await until("the interface", async () => Boolean(await find('[data-testid="welcome"], [aria-label="Projects"]')));
  await run(WATCH);
  const token = await run('return window.localStorage.getItem("agent-bridge.token");');
  if (!token) throw new Error("no token after signing in");
  step("signedIn", { title: await webdriver("GET", "/title"), token: true });

  const repo = join(work, "repo");
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync("git", ["-c", "user.name=Agent Bridge Tests", "-c", "user.email=tests@agent-bridge.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd: repo, stdio: "pipe" });
  writeFileSync(join(repo, "README.md"), "# safari\n");
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "Initial commit");
  const project = await api(token, "POST", "/api/v1/projects", { path: repo });
  await api(token, "POST", "/api/v1/agents", { id: "echo-safari", name: "Echo Safari", command: fixture, args: ["lines"] });
  const first = await api(token, "POST", "/api/v1/sessions", { project_id: project.id, profile_id: "echo-safari", name: "safari first", cols: 100, rows: 30 });
  await until("READY from the program", async () => (await screen(token, first.id)).includes("READY"));

  const terminal = await openSession(token, first.id, "safari first");
  step("live", { phase: await attribute(terminal, "data-phase") });
  step("typed", await typeLine(token, first.id, terminal, "typed in safari"));

  // The window's size as Safari reports it and the terminal's box in the page, before and after: when
  // the program's size does not change, whether the window or the page did.
  const measure = async () => ({
    window: await webdriver("GET", "/window/rect"),
    viewport: await run("return [window.innerWidth, window.innerHeight];"),
    terminal: await run("const box = document.querySelector(arguments[0]).getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)];", terminal),
    controller: await attribute(terminal, "data-controller"),
  });
  const before = await api(token, "GET", `/api/v1/sessions/${first.id}`);
  const beforePage = await measure();
  const asked = await webdriver("POST", "/window/rect", { width: 1000, height: 700 });
  const size = (session) => `${session.live?.cols}x${session.live?.rows}`;
  sizes = { before: size(before), beforePage, asked };
  const after = await until("the new size at the program", async () => {
    const session = await api(token, "GET", `/api/v1/sessions/${first.id}`);
    // The size the program has is the live terminal's (`live.cols`, `live.rows`).
    return size(session) !== size(before) ? session : null;
  }).catch(async (error) => {
    const session = await api(token, "GET", `/api/v1/sessions/${first.id}`);
    sizes = { ...sizes, afterPage: await measure(), atTheEnd: size(session) };
    throw error;
  });
  step("resized", { before: size(before), after: size(after), beforePage, afterPage: await measure() });
  await webdriver("POST", "/window/rect", { width: 1400, height: 900 });

  // The page left and opened again, as when a tab is closed: the terminal is rebuilt by the daemon.
  await webdriver("POST", "/url", { url: "about:blank" });
  await sleep(2000);
  await webdriver("POST", "/url", { url: `http://localhost:${port}/` });
  await until("the interface again", async () => Boolean(await find('[aria-label="Projects"]')));
  await run(WATCH);
  const again = await openSession(token, first.id, "safari first");
  const renderer = await attribute(again, "data-renderer");
  const rebuilt =
    renderer === "webgl"
      ? "drawn with WebGL (not readable from the page)"
      : await until("the earlier line on the rebuilt terminal", () => run("return document.querySelector(arguments[0]).textContent.includes('LINE typed in safari');", again), 10_000).catch(() => false);
  step("reopened", { phase: await attribute(again, "data-phase"), renderer, earlierLineShown: rebuilt });
  step("typedAfterReopen", await typeLine(token, first.id, again, "typed after reopening"));

  const second = await api(token, "POST", "/api/v1/sessions", { project_id: project.id, profile_id: "echo-safari", name: "safari second", cols: 100, rows: 30 });
  await until("READY from the second program", async () => (await screen(token, second.id)).includes("READY"));
  const secondTerminal = await openSession(token, second.id, "safari second");
  step("secondSession", await typeLine(token, second.id, secondTerminal, "typed in the second"));

  step("pageErrors", await run("return window.__qualification ?? [];"));
  for (const session of [first, second]) await api(token, "POST", `/api/v1/sessions/${session.id}/stop`);
  await sleep(1500);
  await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
}

// What Safari showed when a step failed: its address, title and page, a screenshot next to the report,
// and whether the daemon answered the same address from outside Safari.
async function diagnose() {
  const found = {};
  const attempt = async (name, get) => {
    try {
      found[name] = await get();
    } catch (error) {
      found[name] = `unavailable: ${String(error?.message ?? error).slice(0, 200)}`;
    }
  };
  if (sessionUrl) {
    await attempt("url", async () => (await webdriver("GET", "/url")).replace(/#launch=[0-9a-f]+/, "#launch=<code>"));
    await attempt("title", () => webdriver("GET", "/title"));
    await attempt("page", () =>
      run(`return {
        readyState: document.readyState,
        text: (document.body?.innerText ?? "").slice(0, 400),
        root: document.getElementById("root")?.children.length ?? null,
        scripts: [...document.scripts].map((script) => script.src.replace(location.origin, "")),
        errors: window.__qualification ?? null,
      };`),
    );
    await attempt("element search", async () =>
      JSON.stringify(await webdriver("POST", "/elements", { using: "css selector", value: '[aria-label="Projects"]' })).slice(0, 300),
    );
    await attempt("screenshot", async () => {
      const file = options.out.replace(/\.json$/, "") + ".png";
      writeFileSync(file, Buffer.from(await webdriver("GET", "/screenshot"), "base64"));
      return file;
    });
  }
  for (const host of ["localhost", "127.0.0.1"]) {
    await attempt(`fetch ${host}`, async () => {
      const response = await fetch(`http://${host}:${port}/`);
      return `${response.status} ${response.headers.get("content-type")}`;
    });
  }
  await attempt("status", () => cli("status").trim().slice(0, 300));
  return found;
}

try {
  await main();
  report.result = Object.keys(report.steps).length && (report.steps.pageErrors ?? []).length === 0 ? "pass" : "fail";
} catch (error) {
  report.result = "fail";
  report.error = String(error?.message ?? error);
  console.error(report.error);
  report.diagnostics = await diagnose();
  if (sizes) report.diagnostics.sizes = sizes;
  console.error(`diagnostics: ${JSON.stringify(report.diagnostics)}`);
} finally {
  if (sessionUrl) await webdriver("DELETE", "").catch(() => undefined);
  spawnSync(bridge, ["stop", "--yes"], { env });
}
writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
console.log(`safari check: ${report.result}`);
process.exit(report.result === "pass" ? 0 : 1);
