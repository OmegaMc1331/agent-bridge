import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, processAlive, signInLink, state } from "./env";
import { type Sample, caughtUp, followOutput, sample } from "./progress";
import { browserToken, screenText, waitForScreen } from "./terminal";
import {
  STALE_DELETE_REPORT,
  consoleReport,
  countWebglRestorations,
  errorReport,
  isWebglLostReport,
} from "./report";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
  status: string;
  process_id: number | null;
  live: { clients: number; controlled: boolean; cols: number; rows: number } | null;
}

interface Project {
  id: string;
}

type Workspace = Record<string, unknown> & { revision: number };

const BURST = 100_000;
const SETTLE = 600;
const NETWORK_REPORTS = [
  /WebSocket connection to .* failed/i,
  /WebSocket is closed before the connection is established/i,
  /The connection to ws:\/\/.* was interrupted/i,
  /can.t establish a connection to the server/i,
];
// WebKit's report of a request to the daemon that a reload cut short. Playwright turns WebKit's script
// errors in the console into page errors, keeping the console's text as the first line of the stack; the
// interface's request function catches the failure itself.
const CUT_REQUEST =
  /^Fetch API cannot load http:\/\/localhost:\d+\/api\/v1\/\S+ due to access control checks\.$/;

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project | null = null;
let burst: Session;
let echo: Session;
const pageErrors: string[] = [];
let restorations = { restored: 0, reportsAccountedFor: 0 };
let staleDeletes = 0;

function sessionItem(target: Page, name: string) {
  return target
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: name });
}

function terminalOf(target: Page, session: Session) {
  return target.locator(`[data-testid="terminal"][data-session="${session.id}"]`);
}

async function reloadQuickly(target: Page) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await target.reload({ waitUntil: "commit" });
      return;
    } catch (error) {
      if (attempt === 5 || !String(error).includes("Not attached to an active page")) throw error;
      // Retrying at once can meet the same document switch again, as three
      // retries in a row once did on macOS; give it a moment.
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

async function session(id: string): Promise<Session> {
  return api<Session>(token, "GET", `/api/v1/sessions/${id}`);
}

async function expectSearch(
  target: Page,
  session: Session,
  query: string,
  count: string | RegExp,
  regex = false,
) {
  await terminalOf(target, session).click();
  await target.keyboard.press("ControlOrMeta+Shift+F");
  const bar = target.getByTestId("terminal-search");
  const toggle = bar.getByRole("button", { name: /regular expression/ });
  if ((await toggle.getAttribute("aria-pressed")) !== String(regex)) await toggle.click();
  await bar.getByRole("textbox", { name: "Find in terminal" }).fill(query);
  await expect(bar.getByTestId("search-count")).toHaveText(count, { timeout: 30_000 });
  if (regex) await toggle.click();
  await bar.getByRole("textbox", { name: "Find in terminal" }).press("Escape");
  await expect(bar).toBeHidden();
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  restorations = await countWebglRestorations(context);
  page = await context.newPage();
  page.on("pageerror", (error) => {
    if (CUT_REQUEST.test(error.stack?.split("\n")[0] ?? "")) return;
    pageErrors.push(errorReport(error));
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (NETWORK_REPORTS.some((report) => report.test(message.text()))) return;
    if (message.text() === STALE_DELETE_REPORT) {
      staleDeletes += 1;
      return;
    }
    if (!isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `reconnect-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# reconnect\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: "burst-reconnect",
    name: "Burst reconnect",
    command: state().fixture,
    args: ["burst", String(BURST), "burst"],
  });
  await api(token, "POST", "/api/v1/agents", {
    id: "echo-reconnect",
    name: "Echo reconnect",
    command: state().fixture,
    args: ["lines"],
  });
  const start = (name: string, profile: string) =>
    api<Session>(token, "POST", "/api/v1/sessions", {
      project_id: project?.id,
      profile_id: profile,
      name,
      cols: 100,
      rows: 30,
    });
  burst = await start("reconnect burst", "burst-reconnect");
  echo = await start("reconnect echo", "echo-reconnect");
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  for (const profile of ["burst-reconnect", "echo-reconnect"]) {
    await api(token, "DELETE", `/api/v1/agents/${profile}`).catch(() => undefined);
  }
  const workspace = await api<Workspace>(token, "GET", "/api/v1/workspace");
  await api(token, "PUT", "/api/v1/workspace", {
    ...workspace,
    layout: {
      root: { type: "group", id: "group-1", tabs: [], active: null },
      focused_group: "group-1",
      maximized_group: null,
    },
    selected_project: null,
    recent_sessions: [],
  });
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("a reload in the middle of heavy output restores what the scrollback keeps", async () => {
  await sessionItem(page, "reconnect burst").click();
  const view = terminalOf(page, burst);
  await expect(view).toHaveAttribute("data-phase", "live");
  await waitForScreen(token, burst.id, (text) => text.includes("burst WAITING"));
  await view.click();
  const started = Date.now();
  const samples: Sample[] = [];
  const phases: Record<string, number | string | null> = {};
  try {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    phases.reload = Date.now() - started;
    await page.reload();
    await expect(view).toHaveAttribute("data-phase", "live");
    phases.live = Date.now() - started;
    await followOutput({
      token,
      page,
      sessionId: burst.id,
      since: started,
      samples,
      done: (text) => text.includes("burst READY"),
      timeout: 60_000,
      stalledAfter: 15_000,
    });
    phases.daemonReady = Date.now() - started;
    await expect
      .poll(
        async () => {
          const current = await sample(token, page, burst.id, started);
          samples.push(current);
          return caughtUp(current);
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    phases.shown = Date.now() - started;
  } finally {
    const last = samples.at(-1);
    phases.produced = last && last.lastReadAgo !== null ? last.at - last.lastReadAgo : null;
    phases.renderer = last?.browser?.renderer ?? null;
    const report = { browser: test.info().project.name, phases, samples };
    await test.info().attach("burst-progress.json", {
      body: JSON.stringify(report, null, 2),
      contentType: "application/json",
    });
    console.log(
      `BURST-PHASES ${JSON.stringify({ browser: report.browser, ...phases, resyncs: last?.resyncs ?? null })}`,
    );
  }

  await expectSearch(page, burst, "burst READY", "1 of 1");
  await expectSearch(page, burst, "burst 0999[0-9]{2} output", /^(1|100) of 100$/, true);
  await expectSearch(page, burst, "burst 000001 output", "No results");
  const response = await page.evaluate(
    async ({ bearer, id }) => {
      const result = await fetch(`/api/v1/sessions/${id}/export?format=text&scope=all`, {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      return result.headers.get("x-agent-bridge-truncated");
    },
    { bearer: token, id: burst.id },
  );
  expect(response).toBe("true");
});

test("quick reloads leave one live connection and input reaches the agent once", async () => {
  await sessionItem(page, "reconnect echo").click();
  const view = terminalOf(page, echo);
  await expect(view).toHaveAttribute("data-phase", "live");
  for (let round = 0; round < 5; round += 1) await reloadQuickly(page);
  await expect(view).toHaveAttribute("data-phase", "live");
  await expect(view).toHaveAttribute("data-controller", "true");
  await expect.poll(async () => (await session(echo.id)).live?.clients, { timeout: 10_000 }).toBe(1);

  await view.click();
  await page.keyboard.type("after quick reloads");
  await page.keyboard.press("Enter");
  const screen = await waitForScreen(token, echo.id, (text) => text.includes("LINE after quick reloads"));
  expect(screen.split("LINE after quick reloads").length - 1).toBe(1);
});

test("a reload during a window resize ends at the size of the new window", async () => {
  const view = terminalOf(page, echo);
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.waitForTimeout(SETTLE);
  const reference = await view.getAttribute("data-size");
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForTimeout(SETTLE);
  expect(await view.getAttribute("data-size")).not.toBe(reference);

  await page.setViewportSize({ width: 1100, height: 700 });
  await page.reload();
  await expect(view).toHaveAttribute("data-phase", "live");
  await expect(view).toHaveAttribute("data-size", reference ?? "");
  await expect
    .poll(async () => {
      const live = (await session(echo.id)).live;
      return live ? `${String(live.cols)}x${String(live.rows)}` : null;
    })
    .toBe(reference);
  await page.setViewportSize({ width: 1400, height: 900 });
});

test("changing the layout while terminals restore keeps their output", async () => {
  await page.reload({ waitUntil: "commit" });
  await page.getByRole("radio", { name: "Split layout" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await page
    .getByTestId("group")
    .nth(0)
    .getByRole("tab", { name: /reconnect burst/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to group 2" }).click();
  await expect(terminalOf(page, burst)).toHaveAttribute("data-phase", "live");
  await expect(terminalOf(page, echo)).toHaveAttribute("data-phase", "live");
  await expectSearch(page, burst, "burst READY", "1 of 1");
  await expectSearch(page, burst, "burst 0999[0-9]{2} output", /^(1|100) of 100$/, true);
  await expectSearch(page, echo, "LINE after quick reloads", "1 of 1");
});

test("closing the group that shows a session keeps it running and frees its connection", async () => {
  const before = await session(burst.id);
  const group = page.getByTestId("group").nth(1);
  await group.getByRole("button", { name: "Close group" }).click();
  await expect(page.getByTestId("group")).toHaveCount(1);
  await expect.poll(async () => (await session(burst.id)).live?.clients, { timeout: 10_000 }).toBe(0);
  const after = await session(burst.id);
  expect(after.status).toBe("running");
  expect(after.process_id).toBe(before.process_id);
  expect(processAlive(after.process_id ?? 0)).toBe(true);

  await sessionItem(page, "reconnect burst").click();
  await expect(terminalOf(page, burst)).toHaveAttribute("data-phase", "live");
  await expectSearch(page, burst, "burst READY", "1 of 1");
});

test("control moves between two browsers and a reload does not take it back", async ({ browser }) => {
  await sessionItem(page, "reconnect echo").click();
  const mine = terminalOf(page, echo);
  await expect(mine).toHaveAttribute("data-controller", "true");
  // A window saves its workspace 400 ms after the last change. A second window
  // opened sooner shows the previous one (two groups, from the earlier tests)
  // until that save reaches it, and would briefly offer two "Take control"
  // buttons. Wait for the save, so both windows show one group from the start.
  await expect
    .poll(async () => {
      const saved = await api<{ layout: { root: { type: string; active?: string } } }>(
        token,
        "GET",
        "/api/v1/workspace",
      );
      return saved.layout.root.type === "group" ? saved.layout.root.active : null;
    })
    .toBe(echo.id);

  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await other.goto(signInLink());
    await sessionItem(other, "reconnect echo").click();
    const theirs = terminalOf(other, echo);
    await expect(theirs).toHaveAttribute("data-phase", "live");
    await expect(theirs).toHaveAttribute("data-controller", "false");
    await other.getByRole("button", { name: "Take control" }).click();
    await expect(theirs).toHaveAttribute("data-controller", "true");
    await expect(mine).toHaveAttribute("data-controller", "false");

    await page.reload();
    await expect(mine).toHaveAttribute("data-phase", "live");
    await expect(mine).toHaveAttribute("data-controller", "false");
    await mine.click();
    await page.keyboard.type("from the first browser");
    await expect(page.getByText("This window is view-only. Take control to type.")).toBeVisible();

    await theirs.click();
    await other.keyboard.type("from the second browser");
    await other.keyboard.press("Enter");
    const screen = await waitForScreen(token, echo.id, (text) =>
      text.includes("LINE from the second browser"),
    );
    expect(screen).not.toContain("from the first browser");

    await page.getByRole("button", { name: "Take control" }).click();
    await expect(mine).toHaveAttribute("data-controller", "true");
    await expect(theirs).toHaveAttribute("data-controller", "false");
  } finally {
    await otherContext.close();
  }
  await expect(mine).toHaveAttribute("data-controller", "true");
  const text = await screenText(token, echo.id);
  expect(text).toContain("LINE from the second browser");
});

test("the reconnect pages logged no errors", () => {
  console.log(
    `WebGL contexts restored: ${String(restorations.restored)}, deletions reported: ${String(staleDeletes)}`,
  );
  expect(pageErrors).toEqual([]);
  expect(staleDeletes, "deletion reports beyond those of restored WebGL contexts").toBeLessThanOrEqual(
    restorations.reportsAccountedFor,
  );
});
