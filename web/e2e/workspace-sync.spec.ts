import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, type WebSocketRoute, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
}

interface Project {
  id: string;
}

type LayoutNode =
  | { type: "group"; id: string; tabs: string[]; active: string | null }
  | { type: "split"; id: string; children: [LayoutNode, LayoutNode] };

type Workspace = Record<string, unknown> & { revision: number; layout: { root: LayoutNode } };

function activeTabs(node: LayoutNode): (string | null)[] {
  return node.type === "group" ? [node.active] : node.children.flatMap(activeTabs);
}

const PROFILE = "echo-workspace-sync";

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project | null = null;
const sessions: { name: string; session: Session }[] = [];
const events: WebSocketRoute[] = [];
const pageErrors: string[] = [];

async function daemonShows(): Promise<(string | null)[]> {
  return activeTabs((await api<Workspace>(token, "GET", "/api/v1/workspace")).layout.root);
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext();
  // The page's event connection goes through the test, which drops it.
  await context.routeWebSocket(/\/ws\/v1\/events$/, (socket) => {
    socket.connectToServer();
    events.push(socket);
  });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `workspace-sync-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# workspace sync\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo workspace sync",
    command: state().fixture,
    args: ["lines"],
  });
  for (const name of ["sync one", "sync two"]) {
    const session = await api<Session>(token, "POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: PROFILE,
      name,
      cols: 100,
      rows: 30,
    });
    sessions.push({ name, session });
  }
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  await api(token, "DELETE", `/api/v1/agents/${PROFILE}`).catch(() => undefined);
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

test("a change made just before the event connection drops is kept", async () => {
  const terminal = page.getByTestId("terminal").first();
  for (const [round, { name, session }] of [...sessions, ...sessions].entries()) {
    const connections = events.length;
    await page
      .getByRole("complementary", { name: "Projects" })
      .getByTestId("session-item")
      .filter({ hasText: name })
      .click();
    // The page saves a change shortly after it is made, and reloads everything
    // once its event connection is back.
    await events[connections - 1].close();
    await expect.poll(() => events.length, { message: `round ${round}: reconnected` }).toBe(connections + 1);
    await expect.poll(daemonShows, { message: `round ${round}: saved` }).toEqual([session.id]);
    await page.waitForTimeout(500);
    await expect(terminal).toHaveAttribute("data-session", session.id);
    expect(await daemonShows()).toEqual([session.id]);
  }
});

test("the workspace sync page logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
