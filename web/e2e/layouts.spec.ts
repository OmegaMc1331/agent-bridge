import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, processAlive, signInLink, state } from "./env";
import { browserToken } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
  name: string;
  status: string;
  process_id: number | null;
}

interface Project {
  id: string;
}

type Workspace = Record<string, unknown> & { revision: number };

const PROFILE = "echo-layouts";

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project | null = null;
let first: Session;
let second: Session;
const pageErrors: string[] = [];

function sessionItem(name: string) {
  return page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: name });
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext();
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `layouts-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# layouts\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo layouts",
    command: state().fixture,
    args: ["lines"],
  });
  const start = (name: string) =>
    api<Session>(token, "POST", "/api/v1/sessions", {
      project_id: project?.id,
      profile_id: PROFILE,
      name,
      cols: 100,
      rows: 30,
    });
  first = await start("left echo");
  second = await start("right echo");
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  await api(token, "DELETE", `/api/v1/agents/${PROFILE}`).catch(() => undefined);
  for (const saved of await api<{ id: string }[]>(token, "GET", "/api/v1/layouts")) {
    await api(token, "DELETE", `/api/v1/layouts/${saved.id}`).catch(() => undefined);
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

test("a layout is saved, replaced only after confirmation, and reopened without starting anything", async () => {
  await sessionItem("left echo").click();
  await sessionItem("right echo").click();
  await page.getByRole("radio", { name: "Split layout" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await page
    .getByTestId("group")
    .nth(0)
    .getByRole("tab", { name: /right echo/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to group 2" }).click();
  await expect(
    page
      .getByTestId("group")
      .nth(1)
      .getByRole("tab", { name: /right echo/ }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Saved layouts" }).click();
  const dialog = page.getByRole("dialog", { name: "Saved layouts" });
  await expect(dialog.getByText("No saved layouts yet.")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name for the current layout" }).fill("Pair");
  await dialog.getByRole("button", { name: "Save current layout" }).click();
  await expect(dialog.getByTestId("saved-layout")).toHaveCount(1);
  await expect(dialog.getByTestId("saved-layout")).toContainText("2 groups · 2 tabs");

  await dialog.getByRole("textbox", { name: "Name for the current layout" }).fill("pair");
  await dialog.getByRole("button", { name: "Save current layout" }).click();
  await expect(dialog.getByRole("note")).toContainText("Replace “Pair”?");
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect(page.getByText("Replaced the layout “Pair”.")).toBeVisible();
  await expect(dialog.getByTestId("saved-layout")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Done" }).click();

  await page.getByRole("radio", { name: "Single layout" }).click();
  await expect(page.getByTestId("group")).toHaveCount(1);
  await api(token, "POST", `/api/v1/sessions/${second.id}/stop`);
  await expect(sessionItem("right echo")).toHaveAttribute("data-status", "exited");
  await api(token, "DELETE", `/api/v1/sessions/${second.id}`);
  await expect(sessionItem("right echo")).toHaveCount(0);
  const before = await api<Session>(token, "GET", `/api/v1/sessions/${first.id}`);

  await page.keyboard.press("ControlOrMeta+Shift+P");
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("Pair");
  await expect(palette.getByRole("option").first()).toContainText("1 no longer exists");
  await palette.getByRole("combobox").press("Enter");
  await expect(
    page.getByText("Opened the layout “Pair”. 1 session in it was deleted and is left out."),
  ).toBeVisible();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await expect(
    page
      .getByTestId("group")
      .nth(0)
      .getByRole("tab", { name: /left echo/ }),
  ).toBeVisible();
  await expect(page.getByTestId("group").nth(1).getByRole("tab")).toHaveCount(0);

  const after = await api<Session>(token, "GET", `/api/v1/sessions/${first.id}`);
  expect(after.status).toBe("running");
  expect(after.process_id).toBe(before.process_id);
  expect(processAlive(after.process_id ?? 0)).toBe(true);
  const sessions = await api<Session[]>(token, "GET", "/api/v1/sessions");
  expect(sessions.map((session) => session.id)).not.toContain(second.id);
});

test("a saved layout can be renamed and deleted", async () => {
  await page.getByRole("button", { name: "Saved layouts" }).click();
  const dialog = page.getByRole("dialog", { name: "Saved layouts" });
  await dialog.getByRole("button", { name: "Rename Pair" }).click();
  const rename = dialog.getByRole("textbox", { name: "New name for Pair" });
  await rename.fill("Review pair");
  await rename.press("Enter");
  await expect(dialog.getByTestId("saved-layout")).toContainText("Review pair");
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Delete Review pair" }).click();
  await dialog.getByRole("button", { name: "Keep" }).click();
  await expect(dialog.getByTestId("saved-layout")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Delete Review pair" }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog.getByText("No saved layouts yet.")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  expect(await api<unknown[]>(token, "GET", "/api/v1/layouts")).toEqual([]);
});

test("the layout pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
