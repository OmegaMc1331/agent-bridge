import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, type WebSocketRoute, expect, test } from "@playwright/test";

import { api, cli, git, processAlive, signInLink, state } from "./env";
import { browserToken, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

// HARD-01 to HARD-07 in real browsers: the terminal socket goes through a
// route the test controls, so it can be dropped, refused, or kept from
// completing its authentication or its first synchronization.

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
  status: string;
  process_id: number | null;
  live: { clients: number } | null;
}

interface BrowserTerminal {
  sessionId: string;
  phase: string | null;
  connection: { connects: number; timeouts: number; stage: string | null } | null;
}

interface Attempts {
  phase: string | null;
  connects: number;
  timeouts: number;
  stage: string | null;
}

/** What the next terminal socket does: pass everything, or hold back a step. */
type Next = "pass" | "refuse" | "hold-attached" | "hold-snapshot";

const NETWORK_REPORTS = [
  /WebSocket connection to .* failed/i,
  /WebSocket is closed before the connection is established/i,
  /The connection to ws:\/\/.* was interrupted/i,
  /can.t establish a connection to the server/i,
  // WebKit's report of a request made while the daemon was down.
  /^Failed to load resource: Could not connect to the server\.$/,
];
// The test's relay runs in a script of Playwright's, which has no address. It
// may forward what the page sent to a socket the daemon is closing (an ended
// session's, closed right after its `exit`), and Chromium reports that there.
// A send of the page's own on a closed socket throws through the relay and is
// a page error.
const RELAY_REPORT = /WebSocket is already in CLOSING or CLOSED state/;
const CYCLES = 100;

let context: BrowserContext;
let page: Page;
let token = "";
let projectId = "";
let profile = "";
let echo: Session;
let next: Next = "pass";
const open = new Map<WebSocketRoute, WebSocketRoute>();
const pageErrors: string[] = [];

async function attempts(): Promise<Attempts> {
  return page.evaluate((id) => {
    const terminals =
      (window as { agentBridgeTerminals?: () => BrowserTerminal[] }).agentBridgeTerminals?.() ?? [];
    const view = terminals.find((item) => item.sessionId === id);
    return {
      phase: view?.phase ?? null,
      connects: view?.connection?.connects ?? 0,
      timeouts: view?.connection?.timeouts ?? 0,
      stage: view?.connection?.stage ?? null,
    };
  }, echo.id);
}

async function synchronized() {
  await expect.poll(async () => (await attempts()).stage, { timeout: 30_000 }).toBe("synchronized");
  await expect(page.locator(`[data-testid="terminal"][data-session="${echo.id}"]`)).toHaveAttribute(
    "data-phase",
    "live",
  );
}

async function typeOnce(text: string) {
  await page.locator(`[data-testid="terminal"][data-session="${echo.id}"]`).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  const screen = await waitForScreen(token, echo.id, (content) => content.includes(`LINE ${text}`));
  expect(screen.split(`LINE ${text}`).length - 1, `${text} reached the agent once`).toBe(1);
}

function killDaemon() {
  const { pid } = JSON.parse(readFileSync(join(state().data, "daemon.json"), "utf8")) as { pid: number };
  if (process.platform === "win32") execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "pipe" });
  else process.kill(pid, "SIGKILL");
}

// Both ends go, as when the network fails: the daemon must not keep a
// client the page has lost.
function dropCurrent() {
  for (const [socket, server] of open) {
    open.delete(socket);
    // A page may close a socket only with 1000 or a code from 3000.
    void server.close({ code: 1000, reason: "dropped by the test" });
    void socket.close({ code: 1001, reason: "dropped by the test" }).catch(() => undefined);
  }
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (NETWORK_REPORTS.some((report) => report.test(message.text()))) return;
    if (RELAY_REPORT.test(message.text()) && !message.location().url) return;
    if (!isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  await page.routeWebSocket(/\/ws\/v1\/sessions\//, (socket) => {
    const step = next;
    next = "pass";
    if (step === "refuse") {
      void socket.close({ code: 1011, reason: "refused by the test" });
      return;
    }
    const server = socket.connectToServer();
    open.set(socket, server);
    // Once the test has dropped the connection, what the page sent meanwhile
    // goes nowhere, as over a failed network.
    socket.onMessage((message) => {
      if (open.has(socket)) server.send(message);
    });
    server.onMessage((message) => {
      if (step === "hold-attached" && typeof message === "string" && message.includes('"attached"')) return;
      if (step === "hold-snapshot" && typeof message !== "string" && message[0] === 2) return;
      socket.send(message);
    });
    socket.onClose((code, reason) => {
      open.delete(socket);
      void server.close({ code: code !== undefined && code >= 3000 ? code : 1000, reason });
    });
    server.onClose((code, reason) => {
      open.delete(socket);
      void socket.close({ code, reason }).catch(() => undefined);
    });
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `recovery-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# recovery\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  projectId = (await api<{ id: string }>(token, "POST", "/api/v1/projects", { path })).id;
  profile = `echo-recovery-${browserName}`;
  await api(token, "POST", "/api/v1/agents", {
    id: profile,
    name: `Echo recovery ${browserName}`,
    command: state().fixture,
    args: ["lines"],
  });
  echo = await api<Session>(token, "POST", "/api/v1/sessions", {
    project_id: projectId,
    profile_id: profile,
    name: `recovery echo ${browserName}`,
    cols: 100,
    rows: 30,
  });
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: `recovery echo ${browserName}` })
    .click();
  await synchronized();
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (projectId) {
    await api(token, "DELETE", `/api/v1/projects/${projectId}?stop_sessions=true`).catch(() => undefined);
  }
  if (profile) await api(token, "DELETE", `/api/v1/agents/${profile}`).catch(() => undefined);
});

test("a hundred dropped connections each come back, one at a time, and input reaches the agent once", async () => {
  test.setTimeout(600_000);
  const started = await attempts();
  let held = 0;
  for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
    const before = await attempts();
    // Every 25th attempt is kept from completing a step: the page must give it
    // up at its deadline and try again, not wait for ever (HARD-02, HARD-03).
    if (cycle % 25 === 0) {
      next = cycle % 50 === 0 ? "hold-snapshot" : "hold-attached";
      held += 1;
    }
    dropCurrent();
    await expect
      .poll(async () => (await attempts()).connects, { timeout: 30_000 })
      .toBeGreaterThan(before.connects);
    if (cycle % 25 === 0) {
      await expect
        .poll(async () => (await attempts()).timeouts, { timeout: 30_000 })
        .toBeGreaterThan(before.timeouts);
    }
    await synchronized();
    expect(open.size, `cycle ${cycle}: one socket is open`).toBe(1);
    if (cycle % 10 === 0) await typeOnce(`cycle ${cycle}`);
  }
  const after = await attempts();
  expect(after.connects - started.connects).toBeGreaterThanOrEqual(CYCLES + held);
  expect(after.timeouts - started.timeouts).toBe(held);
  await expect
    .poll(async () => (await api<Session>(token, "GET", `/api/v1/sessions/${echo.id}`)).live?.clients, {
      timeout: 10_000,
    })
    .toBe(1);
});

test("a socket the daemon refuses is tried again with growing delays, then works", async () => {
  const before = await attempts();
  next = "refuse";
  dropCurrent();
  await expect
    .poll(async () => (await attempts()).connects, { timeout: 30_000 })
    .toBeGreaterThan(before.connects + 1);
  await synchronized();
  expect(open.size).toBe(1);
  await typeOnce("after a refusal");
});

test("a daemon restart during an attempt ends in the interrupted session, never relaunched", async () => {
  test.setTimeout(180_000);
  const running = await api<Session>(token, "GET", `/api/v1/sessions/${echo.id}`);
  expect(running.process_id).not.toBeNull();
  next = "hold-attached";
  dropCurrent();
  await expect.poll(async () => (await attempts()).stage, { timeout: 30_000 }).toBe("attaching");
  // HARD-04: the daemon goes away while the page waits for its answer.
  killDaemon();
  await expect(page.getByTestId("connection-state")).toHaveText("Reconnecting…");
  cli(["start", "--port", String(state().port)]);
  await expect(page.getByTestId("connection-state")).toContainText("Connected", { timeout: 20_000 });
  const restarted = await api<Session>(token, "GET", `/api/v1/sessions/${echo.id}`);
  expect(restarted.status).toBe("interrupted");
  expect(restarted.process_id).toBeNull();
  await expect.poll(() => processAlive(running.process_id ?? 0), { timeout: 10_000 }).toBe(false);
  // HARD-07: the page shows the interrupted session and stops trying to
  // reach a process that is gone; nothing starts the agent again.
  const view = page.locator(`[data-testid="terminal"][data-session="${echo.id}"]`);
  await expect(view).toHaveAttribute("data-phase", "ended", { timeout: 30_000 });
  await page.waitForTimeout(2_000);
  const later = await api<Session>(token, "GET", `/api/v1/sessions/${echo.id}`);
  expect(later.status).toBe("interrupted");
  expect(later.process_id).toBeNull();
});

test("the recovery page logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
