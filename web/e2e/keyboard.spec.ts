import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken, waitForScreen } from "./terminal";

// The interface with the keyboard alone (FQ-Q08 of the final qualification): the dialog contract of
// keyboard-shortcuts.md (HARD-26), a session started and used without the mouse, the way out of a
// terminal, and a visible focus on every control reached with Tab. The qualification runs it with
// AGENT_BRIDGE_E2E_KEYBOARD=1. Screen readers are not covered.
test.describe.configure({ mode: "serial" });

interface Project {
  id: string;
  name: string;
}

const PROFILE = "echo-keyboard";
let context: BrowserContext;
let page: Page;
let token = "";
let project: Project | null = null;
const findings: Record<string, unknown> = {};

const insideDialog = (name: string) =>
  page.evaluate((title) => {
    const dialog = [...document.querySelectorAll("dialog[open]")].find((element) =>
      element.textContent?.includes(title),
    );
    return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
  }, name);

const insideTerminal = () =>
  page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="terminal"]')));

// Presses Tab until the focused element matches, at most `limit` times.
async function tabTo(matches: () => Promise<boolean>, limit = 25) {
  for (let index = 0; index < limit; index++) {
    if (await matches()) return true;
    await page.keyboard.press("Tab");
  }
  return matches();
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  page = await context.newPage();
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `keyboard-${test.info().project.name}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# keyboard\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo keyboard",
    command: state().fixture,
    args: ["lines"],
  });
  await page.reload();
  await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
});

test.afterAll(async () => {
  console.log(`keyboard findings: ${JSON.stringify(findings)}`);
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  await api(token, "DELETE", `/api/v1/agents/${PROFILE}`).catch(() => undefined);
});

test("the new-session dialog opens on its first field, keeps Tab inside and gives the focus back", async () => {
  const opener = page.getByRole("button", { name: `New session in ${project?.name}`, exact: true });
  // The starting point only; the dialog is opened with the keyboard.
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Project")).toBeFocused();
  for (let index = 0; index < 30; index++) {
    await page.keyboard.press("Tab");
    expect(await insideDialog("New session")).toBe(true);
  }
  for (let index = 0; index < 30; index++) {
    await page.keyboard.press("Shift+Tab");
    expect(await insideDialog("New session")).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("a session is started, used and left with the keyboard alone", async () => {
  const opener = page.getByRole("button", { name: `New session in ${project?.name}`, exact: true });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog).toBeVisible();
  // To the agents, then with the arrows to the test's own.
  expect(
    await tabTo(() =>
      page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name === "agent"),
    ),
  ).toBe(true);
  let chosen = false;
  for (let index = 0; index < 12 && !chosen; index++) {
    chosen = await page.evaluate(
      (id) => (document.activeElement as HTMLInputElement | null)?.value === id,
      PROFILE,
    );
    if (!chosen) await page.keyboard.press("ArrowDown");
  }
  expect(chosen).toBe(true);
  await expect(dialog.locator(`input[name="agent"][value="${PROFILE}"]`)).toBeChecked();
  expect(
    await tabTo(() => page.evaluate(() => document.activeElement?.textContent?.trim() === "Start session")),
  ).toBe(true);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();

  // The dialog hands the focus to the new terminal.
  const terminal = page.getByTestId("terminal").first();
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await expect.poll(insideTerminal).toBe(true);
  const sessionId = (await terminal.getAttribute("data-session")) ?? "";
  await waitForScreen(token, sessionId, (text) => text.includes("READY"));
  await page.keyboard.type("typed with the keyboard");
  await page.keyboard.press("Enter");
  await waitForScreen(token, sessionId, (text) => text.includes("LINE typed with the keyboard"));

  // Tab belongs to the program in a terminal (keyboard-shortcuts.md); the palette is the way out.
  await page.keyboard.press("Tab");
  expect(await insideTerminal()).toBe(true);
  await page.keyboard.press("ControlOrMeta+Shift+P");
  const palette = page.getByRole("dialog").last();
  await expect(palette).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("INPUT");
  await page.keyboard.type("Show supervision");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("supervision-view")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+O");
  await expect(page.getByTestId("supervision-view")).toBeHidden();
  await expect(terminal).toBeVisible();
});

test("every control reached with Tab is visible and shows that it has the focus", async () => {
  // From the first control of the page: browsers differ on where Tab starts once the focus is lost.
  await page.evaluate(() =>
    (
      document.querySelector(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      ) as HTMLElement | null
    )?.focus(),
  );
  const describe = () =>
    page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      return element
        ? `${element.tagName.toLowerCase()} ${element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 30)}`
        : "none";
    });
  findings.start = await describe();
  const stops: { name: string; visible: boolean; indicated: boolean; element: string }[] = [];
  for (let index = 0; index < 60; index++) {
    // The first control itself, then each one Tab reaches.
    if (index > 0) await page.keyboard.press("Tab");
    if (index < 3) findings[`after${index}`] = await describe();
    if (await insideTerminal()) break;
    const stop = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element || element === document.body) return null;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const outlined = style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
      const shadowed = style.boxShadow !== "none" && style.boxShadow !== "";
      return {
        name:
          element.getAttribute("aria-label") ??
          element.textContent?.trim().slice(0, 40) ??
          `${element.tagName.toLowerCase()}`,
        visible: box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight,
        indicated: outlined || shadowed,
        element: `${element.tagName.toLowerCase()}[role=${element.getAttribute("role")}] outline=${style.outlineStyle}/${style.outlineWidth} shadow=${style.boxShadow.slice(0, 40)} bg=${style.backgroundColor} class=${element.className.toString().slice(0, 120)}`,
      };
    });
    if (!stop) continue;
    if (stops.some((seen) => seen.name === stop.name) && stops.length > 5) break;
    stops.push(stop);
  }
  findings.tabStops = stops.length;
  findings.withoutIndicator = stops
    .filter((stop) => !stop.indicated)
    .map((stop) => `${stop.name}: ${stop.element}`);
  findings.hidden = stops.filter((stop) => !stop.visible).map((stop) => stop.name);
  expect(stops.length).toBeGreaterThan(5);
  expect(findings.hidden).toEqual([]);
  expect(findings.withoutIndicator).toEqual([]);
});
