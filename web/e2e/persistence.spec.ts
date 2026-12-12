import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, processAlive, signInLink, state } from "./env";
import { browserToken, screenText, typeInto, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
  name: string;
  status: string;
  process_id: number | null;
  live: { clients: number } | null;
}

interface Project {
  id: string;
  name: string;
}

type LayoutNode =
  | { type: "group"; id: string; tabs: string[]; active: string | null }
  | { type: "split"; id: string; children: [LayoutNode, LayoutNode] };

type Workspace = Record<string, unknown> & { revision: number; layout: { root: LayoutNode } };

function activeTabs(node: LayoutNode): (string | null)[] {
  return node.type === "group" ? [node.active] : node.children.flatMap(activeTabs);
}

const PROFILE = "echo-persistence";

let context: BrowserContext;
let page: Page;
let token = "";
let alpha: Session;
let beta: Session;
const projects: Project[] = [];
const pageErrors: string[] = [];

function repository(name: string): string {
  const path = join(state().home, name);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), `# ${name}\n`);
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  return path;
}

function watch(target: Page): Page {
  target.on("console", (message) => {
    if (message.type() === "error" && !isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  target.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  return target;
}

function sessionItem(name: string) {
  return page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: name });
}

async function current(session: Session): Promise<Session> {
  return api<Session>(token, "GET", `/api/v1/sessions/${session.id}`);
}

async function expectStillRunning(session: Session) {
  const now = await current(session);
  expect(now.status).toBe("running");
  expect(now.process_id).toBe(session.process_id);
  expect(processAlive(session.process_id ?? 0)).toBe(true);
}

async function typeInTerminal(index: number, text: string) {
  await page.getByTestId("terminal").nth(index).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext();
  page = watch(await context.newPage());
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo persistence",
    command: state().fixture,
    args: ["lines"],
  });
  const created: Session[] = [];
  for (const name of ["alpha", "beta"]) {
    const project = await api<Project>(token, "POST", "/api/v1/projects", {
      path: repository(`${name}-${browserName}`),
    });
    projects.push(project);
    created.push(
      await api<Session>(token, "POST", "/api/v1/sessions", {
        project_id: project.id,
        profile_id: PROFILE,
        name: `${name} echo`,
        cols: 100,
        rows: 30,
      }),
    );
  }
  [alpha, beta] = created;
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  for (const project of projects) {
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

test("moving between projects keeps every session running", async () => {
  const sidebar = page.getByRole("complementary", { name: "Projects" });
  await expect(sessionItem("alpha echo")).toBeVisible();
  await expect(sessionItem("beta echo")).toBeVisible();
  const terminal = page.getByTestId("terminal").first();

  await sessionItem("alpha echo").click();
  await expect(terminal).toHaveAttribute("data-session", alpha.id);
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await waitForScreen(token, alpha.id, (text) => text.includes("READY"));
  await typeInTerminal(0, "alpha first");
  await waitForScreen(token, alpha.id, (text) => text.includes("LINE alpha first"));

  await sessionItem("beta echo").click();
  await expect(terminal).toHaveAttribute("data-session", beta.id);
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await waitForScreen(token, beta.id, (text) => text.includes("READY"));
  await typeInTerminal(0, "beta first");
  await waitForScreen(token, beta.id, (text) => text.includes("LINE beta first"));

  const alphaProject = sidebar.getByRole("button", { name: new RegExp(`^${projects[0].name}( \\d+)?$`) });
  await alphaProject.click();
  await expect(alphaProject).toHaveAttribute("aria-expanded", "false");
  await expect(sessionItem("alpha echo")).toBeHidden();
  await expectStillRunning(alpha);
  await alphaProject.click();
  await expect(alphaProject).toHaveAttribute("aria-expanded", "true");

  await sessionItem("alpha echo").click();
  await expect(terminal).toHaveAttribute("data-session", alpha.id);
  await expect(terminal).toHaveAttribute("data-phase", "live");
  const alphaScreen = await screenText(token, alpha.id);
  expect(alphaScreen).toContain("LINE alpha first");
  expect(alphaScreen).not.toContain("beta first");
  expect(await screenText(token, beta.id)).not.toContain("alpha first");
  await expectStillRunning(alpha);
  await expectStillRunning(beta);
});

test("closing the browser keeps agents running and reopening it restores sessions, terminals and the workspace", async ({
  browser,
}) => {
  await page.getByRole("radio", { name: "Split layout" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await page
    .getByTestId("group")
    .nth(0)
    .getByRole("tab", { name: /beta echo/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to group 2" }).click();
  const terminals = page.getByTestId("terminal");
  await expect(terminals.nth(0)).toHaveAttribute("data-session", alpha.id);
  await expect(terminals.nth(1)).toHaveAttribute("data-session", beta.id);
  await expect(terminals.nth(1)).toHaveAttribute("data-phase", "live");
  await expect
    .poll(async () => activeTabs((await api<Workspace>(token, "GET", "/api/v1/workspace")).layout.root))
    .toEqual([alpha.id, beta.id]);

  const storage = await context.storageState();
  await context.close();

  await expect.poll(async () => (await current(alpha)).live?.clients).toBe(0);
  await expect.poll(async () => (await current(beta)).live?.clients).toBe(0);
  await expectStillRunning(alpha);
  await expectStillRunning(beta);
  await typeInto(token, beta.id, "typed while the browser was closed\r");
  await waitForScreen(token, beta.id, (text) => text.includes("LINE typed while the browser was closed"));

  context = await browser.newContext({ storageState: storage });
  page = watch(await context.newPage());
  await page.goto(state().url);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-layout", "split");
  const reopened = page.getByTestId("terminal");
  await expect(reopened).toHaveCount(2);
  await expect(reopened.nth(0)).toHaveAttribute("data-session", alpha.id);
  await expect(reopened.nth(1)).toHaveAttribute("data-session", beta.id);
  await expect(reopened.nth(0)).toHaveAttribute("data-phase", "live");
  await expect(reopened.nth(1)).toHaveAttribute("data-phase", "live");
  await expect(reopened.nth(1)).toHaveAttribute("data-controller", "true");

  const betaScreen = await screenText(token, beta.id);
  expect(betaScreen).toContain("LINE beta first");
  expect(betaScreen).toContain("LINE typed while the browser was closed");
  expect(await screenText(token, alpha.id)).toContain("LINE alpha first");
  await expectStillRunning(alpha);
  await expectStillRunning(beta);

  await typeInTerminal(1, "after reopening");
  await waitForScreen(token, beta.id, (text) => text.includes("LINE after reopening"));
});

test("the reopened pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
