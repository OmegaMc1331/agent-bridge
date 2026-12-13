import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
let projectPath = "";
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
  projectPath = path;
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

interface FocusSeen {
  focusVisible: boolean;
  style: string;
  width: number;
  color: string;
  background: string;
  contrast: number;
}

/** How the focused element shows its focus: its outline, and the outline's contrast with what is behind it. */
async function focusSeen(): Promise<FocusSeen | null> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return null;
    const rgba = (color: string): number[] => {
      const numbers = (color.match(/[\d.]+/g) ?? []).map(Number);
      const scale = color.startsWith("color(") ? 255 : 1;
      return [numbers[0] * scale, numbers[1] * scale, numbers[2] * scale, numbers[3] ?? 1];
    };
    const luminance = ([r, g, b]: number[]) => {
      const [lr, lg, lb] = [r, g, b].map((value) => {
        const channel = value / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const style = getComputedStyle(element);
    // An outline drawn inside the element lies on the element's own background.
    let behind: HTMLElement | null = parseFloat(style.outlineOffset) < 0 ? element : element.parentElement;
    let background = "rgb(0, 0, 0)";
    while (behind) {
      const color = getComputedStyle(behind).backgroundColor;
      if (rgba(color)[3] > 0.5) {
        background = color;
        break;
      }
      behind = behind.parentElement;
    }
    const [outline, under] = [luminance(rgba(style.outlineColor)), luminance(rgba(background))];
    return {
      focusVisible: element.matches(":focus-visible"),
      style: style.outlineStyle,
      width: parseFloat(style.outlineWidth),
      color: style.outlineColor,
      background,
      contrast: (Math.max(outline, under) + 0.05) / (Math.min(outline, under) + 0.05),
    };
  });
}

/** Checks that the control the keyboard reached shows it: an outline of at least 2 px whose contrast with
 * what is behind it is at least 3:1, and pixels that differ from the same control without the focus. */
async function expectVisibleFocus(name: string, browserName: string) {
  const seen = await focusSeen();
  const box = await page.evaluate(() => {
    const rect = (document.activeElement as HTMLElement).getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  const clip = {
    x: Math.max(0, box.x - 4),
    y: Math.max(0, box.y - 4),
    width: Math.min(box.width + 8, 1400 - Math.max(0, box.x - 4)),
    height: box.height + 8,
  };
  await page.mouse.move(1399, 899);
  const focused = await page.screenshot({ clip });
  const focusedElement = await page.evaluateHandle(() => document.activeElement as HTMLElement);
  await focusedElement.evaluate((element) => element.blur());
  const unfocused = await page.screenshot({ clip });
  let forced: FocusSeen | null = null;
  let forcedDiffers: boolean | null = null;
  // Forced colours can be emulated in Chromium only.
  if (browserName === "chromium") {
    await page.emulateMedia({ forcedColors: "active" });
    const forcedUnfocused = await page.screenshot({ clip });
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    forced = await focusSeen();
    forcedDiffers = !(await page.screenshot({ clip })).equals(forcedUnfocused);
    await page.emulateMedia({ forcedColors: "none" });
  }
  const record = { ...seen, differs: !focused.equals(unfocused), forced, forcedDiffers };
  (findings.focus as Record<string, unknown>)[name] = record;
  expect(seen?.focusVisible, `${name} has the keyboard focus`).toBe(true);
  expect(seen?.style, `${name}: outline style`).not.toBe("none");
  expect(seen?.width, `${name}: outline width`).toBeGreaterThanOrEqual(2);
  expect(seen?.contrast, `${name}: outline contrast`).toBeGreaterThanOrEqual(3);
  expect(record.differs, `${name}: focused and unfocused look different`).toBe(true);
  if (browserName === "chromium") {
    expect(forced?.style, `${name}: outline style with forced colours`).not.toBe("none");
    expect(forcedDiffers, `${name}: focus seen with forced colours`).toBe(true);
  }
}

const active = (selector: string) => () =>
  page.evaluate((wanted) => document.activeElement?.matches(wanted) ?? false, selector);

test("the five controls of FQ-F13 show their keyboard focus, reached with Tab and with Shift+Tab", async ({
  browserName,
}) => {
  test.setTimeout(240_000);
  findings.focus = {};
  const tabSelector = '[data-testid="group"] [role="tab"]';
  // From the first control of the page, as in the walk above: Tab entering a terminal stays there.
  const fromTheStart = () =>
    page.evaluate(() =>
      (
        document.querySelector(
          'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ) as HTMLElement | null
      )?.focus(),
    );
  // A terminal's tab, reached forwards, then backwards from the control after it.
  await fromTheStart();
  expect(await tabTo(active(tabSelector), 60)).toBe(true);
  await expectVisibleFocus("terminal tab (Tab)", browserName);
  await fromTheStart();
  expect(await tabTo(active(tabSelector), 60)).toBe(true);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  expect(await active(tabSelector)()).toBe(true);
  await expectVisibleFocus("terminal tab (Shift+Tab)", browserName);

  // A row of the supervision table.
  await page.keyboard.press("ControlOrMeta+Alt+O");
  await expect(page.getByTestId("supervision-view")).toBeVisible();
  expect(await tabTo(active('[data-testid="supervision-row"]'), 40)).toBe(true);
  await expectVisibleFocus("supervision row", browserName);
  await page.keyboard.press("ControlOrMeta+Alt+O");
  await expect(page.getByTestId("supervision-view")).toBeHidden();

  // A changed file and a commit in the Git panel.
  writeFileSync(join(projectPath, "notes.txt"), "a change for the Git panel\n");
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Show or hide the Git panel");
  await page.keyboard.press("Enter");
  const panel = page.getByTestId("git-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator("button[data-path]").first()).toBeVisible();
  await panel.locator("button[data-path]").first().focus();
  await page.keyboard.press("Shift+Tab");
  expect(await tabTo(active("button[data-path]"), 20)).toBe(true);
  await expectVisibleFocus("Git change", browserName);
  await panel.getByRole("tab", { name: "History" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel.locator("button[data-oid]").first()).toBeVisible();
  expect(await tabTo(active("button[data-oid]"), 20)).toBe(true);
  await expectVisibleFocus("Git commit", browserName);
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Show or hide the Git panel");
  await page.keyboard.press("Enter");
  await expect(panel).toBeHidden();

  // A folder in the folder browser of the import dialog.
  mkdirSync(mkdtempSync(join(state().home, "keyboard-folder-")), { recursive: true });
  await page.getByRole("button", { name: "Add project" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Import local repository" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Import a local repository" });
  await expect(dialog).toBeVisible();
  const folder = dialog.locator("li.group > button").first();
  await expect(folder).toBeVisible();
  expect(await tabTo(active("li.group > button"), 20)).toBe(true);
  await expectVisibleFocus("folder", browserName);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
