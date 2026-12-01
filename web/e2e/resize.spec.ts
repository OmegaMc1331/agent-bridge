import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken } from "./terminal";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
}

interface Project {
  id: string;
}

type Workspace = Record<string, unknown> & { revision: number };

const PROFILE = "echo-resize";
const SETTLE = 500;

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project | null = null;
let first: Session;
let second: Session;
const resizes: { session: string; cols: number; rows: number }[] = [];
const pageErrors: string[] = [];

function sessionItem(name: string) {
  return page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: name });
}

function counts(): Record<string, number> {
  const result: Record<string, number> = {};
  for (const resize of resizes) result[resize.session] = (result[resize.session] ?? 0) + 1;
  return result;
}

async function settle() {
  await page.waitForTimeout(SETTLE);
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  page.on("websocket", (socket) => {
    const session = /\/ws\/v1\/sessions\/([0-9a-f-]+)/.exec(socket.url())?.[1];
    if (!session) return;
    socket.on("framesent", (frame) => {
      if (typeof frame.payload !== "string") return;
      const message = JSON.parse(frame.payload) as { type: string; cols?: number; rows?: number };
      if (message.type === "resize") {
        resizes.push({ session, cols: message.cols ?? 0, rows: message.rows ?? 0 });
      }
    });
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `resize-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# resize\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo resize",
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
  first = await start("resize one");
  second = await start("resize two");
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

test("switching tabs never resizes a terminal", async () => {
  await sessionItem("resize one").click();
  await settle();
  await sessionItem("resize two").click();
  const tabs = page.getByTestId("group").nth(0).getByRole("tab");
  await expect(tabs).toHaveCount(2);
  await settle();
  const opened = counts();
  expect(opened[first.id]).toBeGreaterThanOrEqual(1);
  expect(opened[second.id]).toBeGreaterThanOrEqual(1);
  await settle();
  expect(counts()).toEqual(opened);
  resizes.length = 0;

  for (let round = 0; round < 10; round += 1) {
    await tabs.filter({ hasText: "resize one" }).click();
    await tabs.filter({ hasText: "resize two" }).click();
  }
  await settle();
  expect(resizes).toEqual([]);
});

test("dragging a divider resizes each terminal once, after the drag", async () => {
  await page.getByRole("radio", { name: "Split layout" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await page
    .getByTestId("group")
    .nth(0)
    .getByRole("tab", { name: /resize two/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to group 2" }).click();
  await expect(
    page
      .getByTestId("group")
      .nth(1)
      .getByRole("tab", { name: /resize two/ }),
  ).toBeVisible();
  await settle();
  resizes.length = 0;

  const divider = page.getByRole("separator", { name: "Resize columns" });
  const box = await divider.boundingBox();
  if (!box) throw new Error("the divider is not visible");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(box.x - step * 30, y, { steps: 3 });
    await page.waitForTimeout(150);
  }
  expect(resizes).toEqual([]);
  await page.mouse.up();
  await settle();
  expect(counts()).toEqual({ [first.id]: 1, [second.id]: 1 });
  const [narrower, wider] = [
    resizes.find((resize) => resize.session === first.id),
    resizes.find((resize) => resize.session === second.id),
  ];
  expect(narrower && wider && narrower.cols < wider.cols).toBe(true);
});

test("maximizing and restoring resize only the maximized terminal", async () => {
  resizes.length = 0;
  await page.getByTestId("group").nth(0).getByRole("button", { name: "Maximize group" }).click();
  await expect(page.getByTestId("group")).toHaveCount(1);
  await settle();
  expect(counts()).toEqual({ [first.id]: 1 });
  resizes.length = 0;
  await page.getByRole("button", { name: "Restore group" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await settle();
  expect(counts()).toEqual({ [first.id]: 1 });
});

test("the resize pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
