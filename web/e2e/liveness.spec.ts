import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { type Browser, type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

// These scenarios wait out the daemon's real liveness thresholds (30 s and 120 s), so they run in the
// qualification workflow rather than with every push. See docs/terminal-protocol.md#liveness.
test.describe.configure({ mode: "serial" });
const HEADED = process.env.LIVENESS_HEADED === "1";
test.use({
  // A headless browser shows every page, minimized or not, so the background tab scenario needs a window.
  headless: HEADED ? false : undefined,
  // Playwright turns off the throttling of background tabs by default; the background tab scenario needs
  // the browser to behave as it does for people. A window covered by another stays on screen for the page,
  // as Playwright sets it: the scenarios with two windows need both of them shown.
  launchOptions: {
    ignoreDefaultArgs: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
  },
});

const UNRESPONSIVE_AFTER = 30_000;
const DETACH_AFTER = 120_000;
const HEARTBEAT = 10_000;
// A page silent since just after a heartbeat stays responsive for this long, whatever it was doing.
const LONGEST_SAFE_STALL = UNRESPONSIVE_AFTER - HEARTBEAT;
// How late the test may learn that a page sent a frame.
const REPORT_SLACK = 1500;
const HIDDEN_FOR = Number(process.env.LIVENESS_HIDDEN_MS ?? 7 * 60_000);
const NETWORK_REPORTS = [
  /WebSocket connection to .* failed/i,
  /WebSocket is closed before the connection is established/i,
  /The connection to ws:\/\/.* was interrupted/i,
  /can.t establish a connection to the server/i,
];

interface Transport {
  clients: number;
  controlled: boolean;
  unresponsive_clients: number;
  unresponsive_detaches: number;
}

interface Session {
  id: string;
}

let token = "";
let projectId = "";
let session: Session;
const contexts: BrowserContext[] = [];
const pageErrors: string[] = [];
// When each page sent something on a terminal socket, as the test saw it.
const framesSent = new Map<Page, number[]>();

function sentBy(page: Page): number[] {
  return framesSent.get(page) ?? [];
}

/** When the page last sent anything up to `at`. */
function lastSent(page: Page, at = Date.now()): number {
  const before = sentBy(page).filter((sent) => sent <= at);
  expect(before.length, "the page sent frames on its terminal socket").toBeGreaterThan(0);
  return Math.max(...before);
}

/** The longest time between two frames sent by the page from `from` to `to`. */
function longestSilence(page: Page, from: number, to: number): number {
  const times = [lastSent(page, from), ...sentBy(page).filter((sent) => sent > from && sent <= to), to];
  return Math.max(...times.slice(1).map((time, index) => time - (times[index] ?? time)));
}

function terminalOf(target: Page) {
  return target.locator(`[data-testid="terminal"][data-session="${session.id}"]`);
}

async function transport(): Promise<Transport> {
  const diagnostics = await api<{ transport: Transport }>(
    token,
    "GET",
    `/api/v1/sessions/${session.id}/diagnostics`,
  );
  return diagnostics.transport;
}

async function connects(target: Page): Promise<number> {
  return target.evaluate((id) => {
    const terminals =
      (
        window as {
          agentBridgeTerminals?: () => { sessionId: string; connection: { connects: number } | null }[];
        }
      ).agentBridgeTerminals?.() ?? [];
    const found = terminals.find((terminal) => terminal.sessionId === id);
    return found?.connection?.connects ?? 0;
  }, session.id);
}

async function openWindow(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  contexts.push(context);
  return signIn(await context.newPage());
}

/** Signs a page in, shows the session and records what the page sends and logs. */
async function signIn(page: Page): Promise<Page> {
  const sent: number[] = [];
  framesSent.set(page, sent);
  page.on("websocket", (socket) => {
    if (socket.url().includes("/ws/v1/sessions/")) socket.on("framesent", () => sent.push(Date.now()));
  });
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (NETWORK_REPORTS.some((report) => report.test(message.text()))) return;
    // Two windows save the same workspace; the one that saves second is refused and loads the newer copy.
    if (message.text().includes("409") && message.location().url.endsWith("/api/v1/workspace")) return;
    if (!isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  await page.goto(signInLink());
  await showSession(page);
  return page;
}

async function showSession(page: Page) {
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: "liveness echo" })
    .click();
  await expect(terminalOf(page)).toHaveAttribute("data-phase", "live");
}

/** A port nothing listens on, for the browser's DevTools endpoint. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

/** Keeps a measurement with the test and prints it, since the list reporter shows no annotations. */
function record(annotation: { type: string; description: string }) {
  test.info().annotations.push(annotation);
  console.log(`[${annotation.type}] ${annotation.description}`);
}

/** The scenarios with two windows need both on screen: a window that the system hides gives control
 * away, as the protocol intends. */
async function expectOnScreen(...pages: Page[]) {
  for (const page of pages) {
    await expect
      .poll(() => page.evaluate(() => document.visibilityState), { message: "the window is on screen" })
      .toBe("visible");
  }
}

async function closeWindow(page: Page) {
  const context = page.context();
  contexts.splice(contexts.indexOf(context), 1);
  await context.close();
}

/** Stops or resumes a process the way the operating system suspends one: nothing in it runs, but the
 * sockets it opened stay open. */
function suspendProcess(pid: number, suspend: boolean) {
  if (process.platform !== "win32") {
    process.kill(pid, suspend ? "SIGSTOP" : "SIGCONT");
    return;
  }
  const call = suspend ? "NtSuspendProcess" : "NtResumeProcess";
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Add-Type -Namespace Liveness -Name Native -MemberDefinition '[DllImport("ntdll.dll")] public static extern int ${call}(IntPtr process);'; ` +
        `$code = [Liveness.Native]::${call}([System.Diagnostics.Process]::GetProcessById(${pid}).Handle); if ($code -ne 0) { exit 1 }`,
    ],
    { stdio: "pipe" },
  );
}

/** Keeps the page's script busy for `ms`: its timers, socket handlers and drawing all wait. */
function block(page: Page, ms: number): Promise<number> {
  return page.evaluate((duration) => {
    const end = Date.now() + duration;
    let spins = 0;
    while (Date.now() < end) spins += 1;
    return spins;
  }, ms);
}

async function typeLine(page: Page, text: string) {
  await terminalOf(page).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

async function settledTransport(clients: number): Promise<Transport> {
  await expect.poll(async () => (await transport()).clients, { timeout: 30_000 }).toBe(clients);
  return transport();
}

/** Samples the daemon's view of the clients every second while `work` runs. */
async function watchTransport<T>(work: Promise<T>): Promise<{ result: T; samples: Transport[] }> {
  const samples: Transport[] = [];
  let done = false;
  const sampling = (async () => {
    while (!done) {
      samples.push(await transport());
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  try {
    return { result: await work, samples };
  } finally {
    done = true;
    await sampling;
  }
}

test.beforeAll(async ({ browser, browserName }) => {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `liveness-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# liveness\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  projectId = (await api<{ id: string }>(token, "POST", "/api/v1/projects", { path })).id;
  await api(token, "POST", "/api/v1/agents", {
    id: "echo-liveness",
    name: "Echo liveness",
    command: state().fixture,
    args: ["lines"],
  });
  session = await api<Session>(token, "POST", "/api/v1/sessions", {
    project_id: projectId,
    profile_id: "echo-liveness",
    name: "liveness echo",
    cols: 100,
    rows: 30,
  });
  await closeWindow(page);
});

test.afterAll(async () => {
  for (const context of contexts.splice(0)) await context.close();
  if (!token) return;
  if (projectId) {
    await api(token, "DELETE", `/api/v1/projects/${projectId}?stop_sessions=true`).catch(() => undefined);
  }
  await api(token, "DELETE", "/api/v1/agents/echo-liveness").catch(() => undefined);
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("RC-05 a page whose script is stuck hands control over and is disconnected", async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const frozen = await openWindow(browser);
  await expect(terminalOf(frozen)).toHaveAttribute("data-controller", "true");
  const answering = await openWindow(browser);
  await expect(terminalOf(answering)).toHaveAttribute("data-controller", "false");
  const before = await settledTransport(2);
  await expectOnScreen(frozen, answering);

  const startedAt = Date.now();
  const stuck = block(frozen, DETACH_AFTER + 20_000);
  await expect(terminalOf(answering)).toHaveAttribute("data-controller", "true", {
    timeout: UNRESPONSIVE_AFTER + 15_000,
  });
  // The daemon counts the silence from the page's last message, which may be a heartbeat sent up to
  // ten seconds before its script stopped.
  const silentFrom = lastSent(frozen);
  const handedOver = Date.now() - silentFrom;
  expect(handedOver).toBeGreaterThanOrEqual(UNRESPONSIVE_AFTER - REPORT_SLACK);
  expect(handedOver).toBeLessThanOrEqual(UNRESPONSIVE_AFTER + 10_000);
  await typeLine(answering, "typed in the window that answers");
  await waitForScreen(token, session.id, (text) => text.includes("LINE typed in the window that answers"));

  await expect
    .poll(async () => (await transport()).unresponsive_detaches, {
      timeout: DETACH_AFTER,
      intervals: [1000],
    })
    .toBe(before.unresponsive_detaches + 1);
  const detached = Date.now() - silentFrom;
  expect(detached).toBeGreaterThanOrEqual(DETACH_AFTER - REPORT_SLACK);
  expect((await transport()).clients).toBe(1);
  await stuck;

  await expect(terminalOf(frozen)).toHaveAttribute("data-phase", "live", { timeout: 30_000 });
  await expect(terminalOf(frozen)).toHaveAttribute("data-controller", "false");
  expect(await connects(frozen)).toBeGreaterThanOrEqual(2);
  await typeLine(frozen, "typed in the page that came back");
  await expect(frozen.getByText("This window is view-only. Take control to type.")).toBeVisible();
  await closeWindow(answering);
  await expect(terminalOf(frozen)).toHaveAttribute("data-controller", "true");
  await typeLine(frozen, "typed after the other window closed");
  const screen = await waitForScreen(token, session.id, (text) =>
    text.includes("LINE typed after the other window closed"),
  );
  expect(screen).not.toContain("typed in the page that came back");
  record({
    type: "timing",
    description: `after the page's last message (${String(startedAt - silentFrom)} ms before its script stopped), control moved after ${String(handedOver)} ms and it was disconnected after ${String(detached)} ms`,
  });
  await closeWindow(frozen);
});

test("RC-05 a page whose process is suspended is disconnected and attaches again when it resumes", async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "the renderer processes are found through Chromium's DevTools protocol",
  );
  test.setTimeout(6 * 60_000);
  const answering = await openWindow(browser);
  const devtools = await browser.newBrowserCDPSession();
  const renderers = async () => {
    const info = (await devtools.send("SystemInfo.getProcessInfo")) as {
      processInfo: { type: string; id: number }[];
    };
    return info.processInfo.filter((process) => process.type === "renderer").map((process) => process.id);
  };
  const before = new Set(await renderers());
  const suspended = await openWindow(browser);
  const candidates = (await renderers()).filter((pid) => !before.has(pid));
  expect(candidates.length).toBeGreaterThan(0);
  await suspended.getByRole("button", { name: "Take control" }).click();
  await expect(terminalOf(suspended)).toHaveAttribute("data-controller", "true");
  await expect(terminalOf(answering)).toHaveAttribute("data-controller", "false");
  const counted = await settledTransport(2);
  await expectOnScreen(suspended, answering);

  // On Windows the suspension goes through PowerShell, which takes a few seconds to start: the page
  // stops speaking when the last process is stopped, not when the test asks for it.
  for (const pid of candidates) suspendProcess(pid, true);
  const suspendedAt = Date.now();
  try {
    await expect(terminalOf(answering)).toHaveAttribute("data-controller", "true", {
      timeout: UNRESPONSIVE_AFTER + 15_000,
    });
    await expect
      .poll(async () => (await transport()).unresponsive_detaches, {
        timeout: DETACH_AFTER,
        intervals: [1000],
      })
      .toBe(counted.unresponsive_detaches + 1);
    const silentFrom = lastSent(suspended);
    expect(silentFrom).toBeLessThanOrEqual(suspendedAt + REPORT_SLACK);
    expect(Date.now() - silentFrom).toBeGreaterThanOrEqual(DETACH_AFTER - REPORT_SLACK);
  } finally {
    for (const pid of candidates) suspendProcess(pid, false);
  }
  await expect(terminalOf(suspended)).toHaveAttribute("data-phase", "live", { timeout: 30_000 });
  await expect(terminalOf(suspended)).toHaveAttribute("data-controller", "false");
  await expect(terminalOf(answering)).toHaveAttribute("data-controller", "true");
  await closeWindow(answering);
  await closeWindow(suspended);
});

test("RC-06 a page that is busy or slowed down for a while keeps control", async ({
  browser,
  browserName,
}) => {
  test.setTimeout(7 * 60_000);
  const controller = await openWindow(browser);
  await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
  const viewer = await openWindow(browser);
  const before = await settledTransport(2);
  await expectOnScreen(controller, viewer);
  // Busy for as long as the protocol always tolerates, wherever the page was between two heartbeats.
  const busy = await watchTransport(block(controller, LONGEST_SAFE_STALL - 2000));
  expect(Math.max(...busy.samples.map((sample) => sample.unresponsive_clients))).toBe(0);
  await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
  await expect(terminalOf(viewer)).toHaveAttribute("data-controller", "false");

  if (browserName === "chromium") {
    const devtools = await controller.context().newCDPSession(controller);
    // Slowed 6 times (the usual DevTools preset) and 20 times (the slowest), a page on a fast machine
    // still speaks every 10 seconds, but on the hosted Windows runner it went 30.5 s without sending
    // anything at 6 times and 38 s at 20 (audit N-04). A page silent for 30 seconds is unresponsive by
    // the protocol and control may pass to the other window on screen (RC-05). So the page is held to
    // the strict rule whenever it spoke in time, and is never disconnected either way.
    for (const rate of [6, 20]) {
      await expectOnScreen(controller, viewer);
      await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
      await devtools.send("Emulation.setCPUThrottlingRate", { rate });
      const from = Date.now();
      const slowed = await watchTransport(new Promise((resolve) => setTimeout(resolve, 70_000)));
      await devtools.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      const silence = longestSilence(controller, from, Date.now());
      const said = `CPU slowed ${String(rate)} times for 70 s: the page's longest silence was ${String(silence)} ms`;
      const marked = Math.max(...slowed.samples.map((sample) => sample.unresponsive_clients));
      if (silence < UNRESPONSIVE_AFTER - REPORT_SLACK) {
        record({ type: "slowed", description: `${said}; it kept control` });
        expect(silence, said).toBeLessThan(UNRESPONSIVE_AFTER - REPORT_SLACK);
        expect(marked, said).toBe(0);
        await expect(terminalOf(controller), said).toHaveAttribute("data-controller", "true");
      } else {
        const kept = (await terminalOf(controller).getAttribute("data-controller")) === "true";
        record({
          type: "slowed",
          description: `${said}; ${kept ? "it kept control" : "control passed to the window on screen"}`,
        });
        expect(silence, said).toBeLessThan(DETACH_AFTER - 10_000);
        if (!kept) {
          await controller.getByRole("button", { name: "Take control" }).click();
        }
      }
      expect((await transport()).unresponsive_detaches, said).toBe(before.unresponsive_detaches);
    }
    await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
  }
  const after = await transport();
  expect(after.unresponsive_detaches).toBe(before.unresponsive_detaches);
  await typeLine(controller, "typed after being busy");
  await waitForScreen(token, session.id, (text) => text.includes("LINE typed after being busy"));
  await closeWindow(viewer);
  await closeWindow(controller);
});

test("RC-06 a tab left in the background stays attached", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "another tab is brought to the front through Chromium's tab strip");
  test.skip(!HEADED, "a headless browser never hides a page; set LIVENESS_HEADED=1");
  test.setTimeout(HIDDEN_FOR + 4 * 60_000);
  // Playwright has Chromium treat every page it opens as focused, which keeps a page visible in a background
  // tab or a minimized window. It leaves the pages of a browser it attaches to with `noDefaults` as the browser
  // has them, so this scenario starts a browser of its own and attaches to it that way.
  const port = await freePort();
  const own = await playwright.chromium.launch({
    headless: false,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    args: [`--remote-debugging-port=${String(port)}`],
    ignoreDefaultArgs: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
  });
  const attached = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${String(port)}`, {
    noDefaults: true,
  });
  try {
    const context = attached.contexts()[0];
    if (!context) throw new Error("the attached browser has no default context");
    const shown = await signIn(await context.newPage());
    await expect(terminalOf(shown)).toHaveAttribute("data-controller", "true");
    const before = await settledTransport(1);
    const connected = await connects(shown);
    await shown.evaluate(() => {
      const ticks: number[] = [];
      (window as unknown as { livenessTicks: number[] }).livenessTicks = ticks;
      setInterval(() => ticks.push(Date.now()), 10_000);
    });
    // Another tab of the same window comes to the front, as when a person switches tabs.
    const front = await context.newPage();
    await front.bringToFront();
    const devtools = await context.newCDPSession(shown);
    const windowOf = async (page: Page) => {
      const session = page === shown ? devtools : await context.newCDPSession(page);
      return ((await session.send("Browser.getWindowForTarget")) as { windowId: number }).windowId;
    };
    const sameWindow = (await windowOf(front)) === (await windowOf(shown));
    await expect
      .poll(() => shown.evaluate(() => document.visibilityState), {
        message: `the terminal's tab is in the background (the new tab ${sameWindow ? "shares" : "does not share"} its window)`,
      })
      .toBe("hidden");

    const hidden = await watchTransport(new Promise((resolve) => setTimeout(resolve, HIDDEN_FOR)));
    expect(hidden.samples.every((sample) => sample.clients === 1)).toBe(true);
    await shown.bringToFront();
    await expect.poll(() => shown.evaluate(() => document.visibilityState)).toBe("visible");
    await front.close();
    const gaps = await shown.evaluate(() => {
      const ticks = (window as unknown as { livenessTicks: number[] }).livenessTicks;
      return ticks.slice(1).map((tick, index) => tick - (ticks[index] ?? tick));
    });
    const after = await transport();
    expect(after.unresponsive_detaches).toBe(before.unresponsive_detaches);
    expect(await connects(shown)).toBe(connected);
    await expect(terminalOf(shown)).toHaveAttribute("data-phase", "live");
    await expect(terminalOf(shown)).toHaveAttribute("data-controller", "true");
    await typeLine(shown, "typed after the tab came back");
    await waitForScreen(token, session.id, (text) => text.includes("LINE typed after the tab came back"));
    const marked = hidden.samples.filter((sample) => sample.unresponsive_clients > 0).length;
    record({
      type: "background",
      description: `hidden behind another tab for ${String(HIDDEN_FOR)} ms; longest gap between timer ticks ${String(Math.max(0, ...gaps))} ms; marked unresponsive in ${String(marked)} of ${String(hidden.samples.length)} samples`,
    });
    await shown.close();
  } finally {
    await attached.close();
    await own.close();
  }
});

test("RC-07 another window takes control explicitly while the controller is stuck", async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const stuckPage = await openWindow(browser);
  await expect(terminalOf(stuckPage)).toHaveAttribute("data-controller", "true");
  const rescuer = await openWindow(browser);
  await settledTransport(2);
  await expectOnScreen(stuckPage, rescuer);
  const stuck = block(stuckPage, 60_000);
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const asked = Date.now();
  await rescuer.getByRole("button", { name: "Take control" }).click();
  await expect(terminalOf(rescuer)).toHaveAttribute("data-controller", "true");
  expect(Date.now() - asked).toBeLessThan(UNRESPONSIVE_AFTER);
  await typeLine(rescuer, "typed by the window that took control");
  await waitForScreen(token, session.id, (text) =>
    text.includes("LINE typed by the window that took control"),
  );
  await stuck;
  await expect(terminalOf(stuckPage)).toHaveAttribute("data-controller", "false");
  await stuckPage.getByRole("button", { name: "Take control" }).click();
  await expect(terminalOf(stuckPage)).toHaveAttribute("data-controller", "true");
  await expect(terminalOf(rescuer)).toHaveAttribute("data-controller", "false");
  await typeLine(stuckPage, "typed after taking control back");
  await waitForScreen(token, session.id, (text) => text.includes("LINE typed after taking control back"));
  await closeWindow(rescuer);
  await closeWindow(stuckPage);
});

test("RC-08 a page that answers again does not take control back by itself", async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const returning = await openWindow(browser);
  await expect(terminalOf(returning)).toHaveAttribute("data-controller", "true");
  const other = await openWindow(browser);
  const before = await settledTransport(2);
  const connected = await connects(returning);
  await expectOnScreen(returning, other);
  const stuck = block(returning, UNRESPONSIVE_AFTER + 15_000);
  await expect(terminalOf(other)).toHaveAttribute("data-controller", "true", {
    timeout: UNRESPONSIVE_AFTER + 15_000,
  });
  await stuck;
  await expect.poll(async () => (await transport()).unresponsive_clients, { timeout: 20_000 }).toBe(0);
  const watched = await watchTransport(new Promise((resolve) => setTimeout(resolve, 15_000)));
  expect(watched.samples.every((sample) => sample.clients === 2)).toBe(true);
  await expect(terminalOf(returning)).toHaveAttribute("data-controller", "false");
  await expect(terminalOf(other)).toHaveAttribute("data-controller", "true");
  expect(await connects(returning)).toBe(connected);
  expect((await transport()).unresponsive_detaches).toBe(before.unresponsive_detaches);
  await typeLine(returning, "typed by the page that came back");
  await expect(returning.getByText("This window is view-only. Take control to type.")).toBeVisible();
  await closeWindow(other);
  await expect(terminalOf(returning)).toHaveAttribute("data-controller", "true");
  await typeLine(returning, "typed once the other window left");
  const screen = await waitForScreen(token, session.id, (text) =>
    text.includes("LINE typed once the other window left"),
  );
  expect(screen).not.toContain("typed by the page that came back");
  await closeWindow(returning);
});

test("the liveness pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
