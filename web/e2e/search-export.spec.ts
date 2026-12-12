import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken, screenText, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
  name: string;
}

interface Project {
  id: string;
}

type Workspace = Record<string, unknown> & { revision: number };

const PROFILE = "history-tools";

let context: BrowserContext;
let page: Page;
let token = "";
let session: Session;
let project: Project | null = null;
const pageErrors: string[] = [];

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ acceptDownloads: true });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `tools-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# tools\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "History fixture",
    command: state().fixture,
    args: ["history", "300", "found"],
  });
  session = await api<Session>(token, "POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: PROFILE,
    name: "History: found / 300",
    cols: 100,
    rows: 30,
  });
  await waitForScreen(token, session.id, (text) => text.includes("found READY"));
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

test("a shortcut assigned in the settings replaces the default and survives a reload", async () => {
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: "History: found / 300" })
    .click();
  await expect(page.getByTestId("terminal")).toHaveAttribute("data-phase", "live");
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Shortcuts" })
    .click();
  await settings.getByRole("button", { name: "Change the shortcut for Find in terminal" }).click();
  await expect(
    settings.getByRole("button", { name: "Recording a shortcut for Find in terminal" }),
  ).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Alt+G");
  await expect
    .poll(
      async () =>
        (await api<{ shortcuts: Record<string, string> }>(token, "GET", "/api/v1/preferences")).shortcuts[
          "terminal.search"
        ],
    )
    .toMatch(/^(Ctrl\+Alt|Alt\+Meta)\+G$/i);
  await settings.getByRole("button", { name: "Done" }).click();

  const bar = page.getByTestId("terminal-search");
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    const terminal = page.getByTestId("terminal");
    await expect(terminal).toHaveAttribute("data-phase", "live");
    await terminal.click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(bar).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Alt+G");
    await expect(bar.getByRole("textbox", { name: "Find in terminal" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();
  }

  await api(token, "PATCH", "/api/v1/preferences", { shortcuts: { "terminal.search": null } });
  await page.reload();
  await expect(page.getByTestId("terminal")).toHaveAttribute("data-phase", "live");
});

test("search finds text in the scrollback without sending it to the agent", async () => {
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: "History: found / 300" })
    .click();
  const terminal = page.getByTestId("terminal");
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await terminal.click();

  await page.keyboard.press("ControlOrMeta+Shift+F");
  const bar = page.getByTestId("terminal-search");
  const input = bar.getByRole("textbox", { name: "Find in terminal" });
  await expect(input).toBeFocused();
  await input.fill("found 000150");
  await expect(bar.getByTestId("search-count")).toHaveText("1 of 1");
  await input.press("Enter");

  await input.fill("output line");
  await expect(bar.getByTestId("search-count")).toHaveText(/ of 300$/);
  await bar.getByRole("button", { name: /Match whole word/ }).click();
  await input.fill("outp");
  await expect(bar.getByTestId("search-count")).toHaveText("No results");
  await bar.getByRole("button", { name: /Match whole word/ }).click();

  await bar.getByRole("button", { name: /Match case/ }).click();
  await input.fill("FOUND 0001");
  await expect(bar.getByTestId("search-count")).toHaveText("No results");
  await bar.getByRole("button", { name: /Match case/ }).click();
  await expect(bar.getByTestId("search-count")).toHaveText(/ of 100$/);

  await bar.getByRole("button", { name: /regular expression/ }).click();
  await input.fill("found 0002[0-4]5");
  await expect(bar.getByTestId("search-count")).toHaveText(/ of 5$/);
  await input.fill("(o+)+x");
  await expect(bar.getByRole("alert")).toContainText("freeze");
  await expect(bar.getByTestId("search-count")).toHaveText("");
  await input.fill("(");
  await expect(bar.getByRole("alert")).toContainText("not a valid regular expression");
  await bar.getByRole("button", { name: /regular expression/ }).click();

  await input.press("Escape");
  await expect(bar).toBeHidden();
  const screen = await screenText(token, session.id);
  expect(screen).not.toContain("LINE");
  expect(screen).not.toContain("0002[0-4]5");
});

test("output exports as plain or coloured text with a safe file name", async () => {
  for (const [format, extension] of [
    ["Plain text (.txt)", "txt"],
    ["Text with colours (.ansi)", "ansi"],
  ] as const) {
    await page.getByRole("button", { name: "Session actions" }).first().click();
    await page.getByRole("menuitem", { name: "Export output…" }).click();
    const dialog = page.getByRole("dialog", { name: "Export History: found / 300" });
    await expect(dialog.getByRole("note")).toContainText("secrets");
    await dialog.getByText(format).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name: "Export" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(
      new RegExp(`^History-found-300-\\d{4}-\\d{2}-\\d{2}-\\d{4}\\.${extension}$`),
    );
    const content = readFileSync(await download.path(), "utf8");
    expect(content).toContain("found 000001");
    expect(content).toContain("found 000300");
    expect(content).toContain("found READY");
    if (extension === "txt") expect(content).not.toContain("\u001b");
    else expect(content).toContain("\u001b[0;32mfound 000001");
    await expect(dialog).toBeHidden();
    await expect(
      page.getByText(new RegExp(`^Saved History-found-300-.*\\.${extension} \\(\\d+ lines\\)\\.$`)),
    ).toBeVisible();
  }
});

test("the search and export pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
