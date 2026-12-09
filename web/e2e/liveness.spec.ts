import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Browser, type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken, waitForScreen } from "./terminal";

// These scenarios wait out the daemon's real liveness thresholds (30 s and 120 s), so they run in the
// qualification workflow rather than with every push. See docs/terminal-protocol.md#liveness.
test.describe.configure({ mode: "serial" });
const HEADED = process.env.LIVENESS_HEADED === "1";
test.use({
  // A headless browser shows every page, minimized or not, so the background tab scenario needs a window.
  headless: HEADED ? false : undefined,
  // Playwright turns off the throttling of background tabs by default; the background tab scenario needs
  // the browser to behave as it does for people.
  launchOptions: {
    ignoreDefaultArgs: [
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
  },
});

const UNRESPONSIVE_AFTER = 30_000;
const DETACH_AFTER = 120_000;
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
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (NETWORK_REPORTS.some((report) => report.test(message.text()))) return;
    // Two windows save the same workspace; the one that saves second is refused and loads the newer copy.
    if (message.text().includes("409") && message.location().url.endsWith("/api/v1/workspace")) return;
    pageErrors.push(message.text());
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

  const startedAt = Date.now();
  const stuck = block(frozen, DETACH_AFTER + 20_000);
  await expect(terminalOf(answering)).toHaveAttribute("data-controller", "true", {
    timeout: UNRESPONSIVE_AFTER + 15_000,
  });
  const handedOver = Date.now() - startedAt;
  expect(handedOver).toBeGreaterThanOrEqual(UNRESPONSIVE_AFTER - 3000);
  await typeLine(answering, "typed in the window that answers");
  await waitForScreen(token, session.id, (text) => text.includes("LINE typed in the window that answers"));

  await expect
    .poll(async () => (await transport()).unresponsive_detaches, {
      timeout: DETACH_AFTER,
      intervals: [1000],
    })
    .toBe(before.unresponsive_detaches + 1);
  const detached = Date.now() - startedAt;
  expect(detached).toBeGreaterThanOrEqual(DETACH_AFTER - 3000);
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
  test.info().annotations.push({
    type: "timing",
    description: `control moved after ${handedOver} ms; disconnected after ${detached} ms`,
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
  const sent: number[] = [];
  suspended.on("websocket", (socket) => socket.on("framesent", () => sent.push(Date.now())));
  const counted = await settledTransport(2);

  const startedAt = Date.now();
  for (const pid of candidates) suspendProcess(pid, true);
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
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(DETACH_AFTER - 3000);
    expect(sent.filter((at) => at > startedAt + 1000)).toEqual([]);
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
  test.setTimeout(5 * 60_000);
  const controller = await openWindow(browser);
  await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
  const viewer = await openWindow(browser);
  const before = await settledTransport(2);
  const busy = await watchTransport(block(controller, 20_000));
  expect(Math.max(...busy.samples.map((sample) => sample.unresponsive_clients))).toBe(0);
  await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
  await expect(terminalOf(viewer)).toHaveAttribute("data-controller", "false");

  if (browserName === "chromium") {
    const devtools = await controller.context().newCDPSession(controller);
    await devtools.send("Emulation.setCPUThrottlingRate", { rate: 20 });
    const slowed = await watchTransport(new Promise((resolve) => setTimeout(resolve, 70_000)));
    await devtools.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    expect(Math.max(...slowed.samples.map((sample) => sample.unresponsive_clients))).toBe(0);
    await expect(terminalOf(controller)).toHaveAttribute("data-controller", "true");
  }
  const after = await transport();
  expect(after.unresponsive_detaches).toBe(before.unresponsive_detaches);
  await typeLine(controller, "typed after being busy");
  await waitForScreen(token, session.id, (text) => text.includes("LINE typed after being busy"));
  await closeWindow(viewer);
  await closeWindow(controller);
});

test("RC-06 a tab left in the background stays attached", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "windows are minimized through Chromium's DevTools protocol");
  test.skip(!HEADED, "a headless browser never hides a page; set LIVENESS_HEADED=1");
  test.setTimeout(HIDDEN_FOR + 4 * 60_000);
  const shown = await openWindow(browser);
  await expect(terminalOf(shown)).toHaveAttribute("data-controller", "true");
  const before = await settledTransport(1);
  const connected = await connects(shown);
  await shown.evaluate(() => {
    const ticks: number[] = [];
    (window as unknown as { livenessTicks: number[] }).livenessTicks = ticks;
    setInterval(() => ticks.push(Date.now()), 10_000);
  });
  const devtools = await shown.context().newCDPSession(shown);
  const { windowId } = (await devtools.send("Browser.getWindowForTarget")) as { windowId: number };
  await devtools.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
  await expect.poll(() => shown.evaluate(() => document.visibilityState)).toBe("hidden");

  const hidden = await watchTransport(new Promise((resolve) => setTimeout(resolve, HIDDEN_FOR)));
  expect(hidden.samples.every((sample) => sample.clients === 1)).toBe(true);
  await devtools.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
  await expect.poll(() => shown.evaluate(() => document.visibilityState)).toBe("visible");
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
  test.info().annotations.push({
    type: "background",
    description: `hidden ${HIDDEN_FOR} ms; longest gap between timer ticks ${Math.max(0, ...gaps)} ms; marked unresponsive in ${marked} of ${hidden.samples.length} samples`,
  });
  await closeWindow(shown);
});

test("RC-07 another window takes control explicitly while the controller is stuck", async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const stuckPage = await openWindow(browser);
  await expect(terminalOf(stuckPage)).toHaveAttribute("data-controller", "true");
  const rescuer = await openWindow(browser);
  await settledTransport(2);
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
