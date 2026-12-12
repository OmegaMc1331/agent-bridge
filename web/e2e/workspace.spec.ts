import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { cli, signInLink, state } from "./env";
import { browserToken, screenText, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let token: string;
let sessionId: string;
const consoleErrors: { test: string; message: string }[] = [];
let webglLost = false;
let currentTest = "";

const CRASH_TEST = "a crashed daemon leaves interrupted sessions that are never relaunched";
const SHUTDOWN_TEST =
  "stopping Agent Bridge shows the stopped screen and the page recovers when it starts again";
const DISCONNECTING_TESTS = new Set([CRASH_TEST, SHUTDOWN_TEST]);
const BROWSER_NETWORK_REPORTS = [
  /WebSocket connection to .* failed/i,
  /Failed to load resource/i,
  /NS_ERROR_WEBSOCKET_CONNECTION_REFUSED/i,
  /can.t establish a connection to the server/i,
  /The connection to ws:\/\/.* was interrupted/i,
];

function killProcess(pid: number) {
  if (process.platform === "win32") execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "pipe" });
  else process.kill(pid, "SIGKILL");
}

function daemonPid(): number {
  const info = JSON.parse(readFileSync(join(state().data, "daemon.json"), "utf8")) as { pid: number };
  return info.pid;
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext();
  page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (isWebglLostReport(message)) webglLost = true;
    else consoleErrors.push({ test: currentTest, message: consoleReport(message) });
  });
  page.on("pageerror", (error) => consoleErrors.push({ test: currentTest, message: errorReport(error) }));
});

test.beforeEach(() => {
  currentTest = test.info().title;
});

test.afterAll(async () => {
  await context?.close();
});

test("a visit without a sign-in link is refused", async ({ browser }) => {
  const stranger = await browser.newPage();
  await stranger.goto(state().url);
  await expect(stranger.getByTestId("signed-out")).toBeVisible();
  await expect(stranger.getByText("agent-bridge open")).toBeVisible();
  await stranger.close();
});

test("the one-time link signs in, disappears from the address bar and cannot be reused", async ({
  browser,
}) => {
  const link = signInLink();
  await page.goto(link);
  await expect(page.getByTestId("welcome")).toBeVisible();
  expect(page.url()).not.toContain("launch=");
  token = await browserToken(page);

  const replay = await browser.newPage();
  await replay.goto(link);
  await expect(replay.getByText("This sign-in link has expired")).toBeVisible();
  await replay.close();
});

test("a local repository can be imported", async () => {
  await page.getByRole("button", { name: "Import repository" }).click();
  const dialog = page.getByRole("dialog", { name: "Import a local repository" });
  await expect(dialog).toBeVisible();
  const pathInput = dialog.getByLabel("Folder path");
  await expect(pathInput).not.toHaveValue("");
  await pathInput.fill(state().repo);
  await pathInput.press("Enter");
  await expect(dialog.getByText(state().repo, { exact: false }).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Import this folder" }).click();
  await expect(dialog).toBeHidden();
  const sidebar = page.getByRole("complementary", { name: "Projects" });
  await expect(sidebar.getByText("demo-repo")).toBeVisible();
  await expect(sidebar.getByText("main")).toBeVisible();
});

test("a custom agent can be added and validated", async () => {
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Agents" }).click();
  await expect(settings.getByTestId("agent-row").first()).toBeVisible();
  await settings.getByRole("button", { name: "Add agent" }).click();
  const editor = page.getByRole("dialog", { name: "Add an agent" });
  await editor.getByLabel("Name").fill("Echo fixture");
  await editor.getByLabel("Command").fill(state().fixture);
  await editor.getByRole("button", { name: "Check" }).click();
  await expect(editor.getByText("Found")).toBeVisible();
  await editor.getByLabel("Arguments").fill("lines");
  await editor.getByRole("button", { name: "Add variable" }).click();
  await editor.getByLabel("Name of variable 1").fill("AB_E2E_TOKEN");
  const typed = editor.getByLabel("Value of AB_E2E_TOKEN");
  await typed.fill("e2e-hidden-value");
  await expect(typed).toHaveAttribute("type", "password");
  await editor.getByRole("button", { name: "Add agent" }).click();
  await expect(editor).toBeHidden();
  await expect(settings.getByText("Echo fixture")).toBeVisible();

  const listed = await page.evaluate(async (bearer) => {
    const response = await fetch("/api/v1/agents", { headers: { Authorization: `Bearer ${bearer}` } });
    return response.text();
  }, token);
  expect(listed).toContain("AB_E2E_TOKEN");
  expect(listed).not.toContain("e2e-hidden-value");
  await settings.getByRole("button", { name: "Edit Echo fixture" }).click();
  const edit = page.getByRole("dialog", { name: "Edit Echo fixture" });
  const stored = edit.getByLabel("Value of AB_E2E_TOKEN");
  await expect(stored).toHaveValue("");
  await expect(stored).toHaveAttribute("placeholder", "Stored value, hidden");
  await edit.getByRole("button", { name: "Show values" }).click();
  await expect(stored).toHaveValue("e2e-hidden-value");
  await expect(stored).toHaveAttribute("type", "text");
  await edit.getByRole("button", { name: "Hide values" }).click();
  await expect(stored).toHaveAttribute("type", "password");
  await edit.getByRole("button", { name: "Cancel" }).click();
  await expect(edit).toBeHidden();
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(settings).toBeHidden();
});

test("a session runs the agent in a real terminal that takes keyboard input", async () => {
  await page.getByRole("button", { name: "New session" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await dialog.getByText("Echo fixture").click();
  await dialog.getByLabel("Session name (optional)").fill("Echo one");
  await dialog.getByRole("button", { name: "Start session" }).click();
  await expect(dialog).toBeHidden();

  const terminal = page.getByTestId("terminal").first();
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await expect(terminal).toHaveAttribute("data-controller", "true");
  // A browser that gives the page a WebGL context lost from the start gets terminals drawn without it.
  if (webglLost) await expect(terminal).toHaveAttribute("data-renderer", "dom");
  sessionId = (await terminal.getAttribute("data-session")) ?? "";
  expect(sessionId).not.toBe("");
  await waitForScreen(token, sessionId, (text) => text.includes("READY"));

  await terminal.click();
  await page.keyboard.type("hello from the browser");
  await page.keyboard.press("Enter");
  await waitForScreen(token, sessionId, (text) => text.includes("LINE hello from the browser"));

  await page.keyboard.type("héllo 漢字");
  await page.keyboard.press("Enter");
  await waitForScreen(token, sessionId, (text) => text.includes("LINE héllo 漢字"));
  await expect(page.getByTestId("session-item")).toHaveAttribute("data-status", "running");
});

test("a second tab watches read-only until it takes control", async () => {
  const second = await context.newPage();
  await second.goto(state().url);
  await second.getByTestId("session-item").click();
  const secondTerminal = second.getByTestId("terminal").first();
  await expect(secondTerminal).toHaveAttribute("data-phase", "live");
  await expect(secondTerminal).toHaveAttribute("data-controller", "false");
  await expect(second.getByText("View only").first()).toBeVisible();

  await secondTerminal.click();
  await second.keyboard.type("ignored");
  await expect(second.getByText("This window is view-only. Take control to type.")).toBeVisible();
  const before = await screenText(token, sessionId);
  expect(before).not.toContain("ignored");

  await second.getByRole("button", { name: "Take control" }).click();
  await expect(secondTerminal).toHaveAttribute("data-controller", "true");
  await expect(page.getByTestId("terminal").first()).toHaveAttribute("data-controller", "false");
  await secondTerminal.click();
  await second.keyboard.type("typed in tab two");
  await second.keyboard.press("Enter");
  await waitForScreen(token, sessionId, (text) => text.includes("LINE typed in tab two"));

  await second.close();
  await expect(page.getByTestId("terminal").first()).toHaveAttribute("data-controller", "true");
});

test("layouts split the workspace and survive a reload", async () => {
  await page.getByRole("radio", { name: "Split layout" }).click();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-layout", "split");
  await expect(page.getByTestId("group")).toHaveCount(2);
  await page.getByRole("radio", { name: "Quad layout" }).click();
  await expect(page.getByTestId("group")).toHaveCount(4);
  await page.getByRole("radio", { name: "Split layout" }).click();
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-layout", "split");
  const terminal = page.getByTestId("terminal").first();
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await expect(terminal).toHaveAttribute("data-session", sessionId);
});

test("reconnecting after a reload restores the full screen", async () => {
  const restored = await screenText(token, sessionId);
  expect(restored).toContain("LINE hello from the browser");
  expect(restored).toContain("LINE typed in tab two");
});

test("stopping keeps the history and restarting starts a fresh process", async () => {
  await page.getByRole("button", { name: "Session actions" }).first().click();
  await page.getByRole("menuitem", { name: "Stop", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Stop Echo one?" });
  await confirm.getByRole("button", { name: "Stop session" }).click();
  await expect(page.getByTestId("session-item")).toHaveAttribute("data-status", "exited");
  await expect(page.getByTestId("terminal").first()).toHaveAttribute("data-phase", "ended");
  const history = await screenText(token, sessionId);
  expect(history).toContain("LINE hello from the browser");

  await page.getByRole("button", { name: "Restart" }).click();
  await expect(page.getByTestId("session-item")).toHaveAttribute("data-status", "running");
  await expect(page.getByTestId("terminal").first()).toHaveAttribute("data-phase", "live");
  await waitForScreen(token, sessionId, (text) => text.includes("READY") && !text.includes("LINE hello"));
});

test(CRASH_TEST, async () => {
  const before = await screenText(token, sessionId);
  expect(before).toContain("READY");
  killProcess(daemonPid());
  await expect(page.getByTestId("connection-state")).toHaveText("Reconnecting…");
  cli(["start", "--port", String(state().port)]);
  await expect(page.getByTestId("connection-state")).toContainText("Connected", { timeout: 20_000 });
  await expect(page.getByTestId("session-item")).toHaveAttribute("data-status", "interrupted");
  await expect(page.getByTestId("terminal").first()).toHaveAttribute("data-phase", "ended");
  await expect(page.getByText("stopped unexpectedly", { exact: false }).first()).toBeVisible();
});

test("responses carry a strict content security policy and the API rejects foreign origins", async () => {
  const response = await page.request.get(state().url);
  const csp = response.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect(response.headers()["access-control-allow-origin"]).toBeUndefined();

  const anonymous = await page.request.get(`${state().url}/api/v1/status`);
  expect(anonymous.status()).toBe(401);
  const foreign = await page.request.get(`${state().url}/api/v1/status`, {
    headers: { Authorization: `Bearer ${token}`, Origin: "https://evil.example" },
  });
  expect(foreign.status()).toBe(403);
  const rebound = await page.request.get(`http://127.0.0.1:${state().port}/api/v1/status`, {
    headers: { Authorization: `Bearer ${token}`, Host: `attacker.example:${state().port}` },
  });
  expect(rebound.status()).toBe(403);
});

test("sessions and projects can be deleted without touching the files", async () => {
  await page.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: "Delete Echo one?" })
    .getByRole("button", { name: "Delete session" })
    .click();
  await expect(page.getByTestId("session-item")).toHaveCount(0);
  await page.getByRole("radio", { name: "Single layout" }).click();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-layout", "single");

  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Agents" }).click();
  await settings.getByRole("button", { name: "Delete Echo fixture" }).click();
  await page
    .getByRole("dialog", { name: "Delete Echo fixture?" })
    .getByRole("button", { name: "Delete agent" })
    .click();
  await expect(settings.getByText("Echo fixture")).toHaveCount(0);
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(settings).toBeHidden();

  const sidebar = page.getByRole("complementary", { name: "Projects" });
  await sidebar.getByText("demo-repo").hover();
  await sidebar.getByRole("button", { name: "demo-repo actions" }).click();
  await page.getByRole("menuitem", { name: "Remove from Agent Bridge" }).click();
  await page
    .getByRole("dialog", { name: "Remove demo-repo?" })
    .getByRole("button", { name: "Remove project" })
    .click();
  await expect(page.getByTestId("welcome")).toBeVisible();
  expect(existsSync(join(state().repo, "README.md"))).toBe(true);
  expect(existsSync(join(state().repo, ".git"))).toBe(true);
});

test(SHUTDOWN_TEST, async () => {
  cli(["stop", "--yes"]);
  await expect(page.getByTestId("stopped")).toBeVisible();
  cli(["start", "--port", String(state().port)]);
  await expect(page.getByTestId("stopped")).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId("welcome")).toBeVisible();
});

test("the page logged no errors", () => {
  const unexpected = consoleErrors.filter(
    ({ test: during, message }) =>
      !DISCONNECTING_TESTS.has(during) || !BROWSER_NETWORK_REPORTS.some((report) => report.test(message)),
  );
  expect(unexpected).toEqual([]);
});
