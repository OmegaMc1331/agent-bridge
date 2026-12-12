import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, processAlive, root, signInLink, state } from "./env";
import { browserToken, screenText, typeInto, waitForOutput, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
  name: string;
  status: string;
  unread: boolean;
  process_id: number | null;
  live: { clients: number } | null;
}

interface Project {
  id: string;
  name: string;
}

type LayoutNode =
  | { type: "group"; id: string; tabs: string[]; active: string | null }
  | { type: "split"; id: string; direction: "horizontal" | "vertical"; children: [LayoutNode, LayoutNode] };

interface Layout {
  root: LayoutNode;
  focused_group: string;
  maximized_group: string | null;
}

type Workspace = Record<string, unknown> & { revision: number; layout: Layout };

const PROFILE = "echo-scenario";
const KEYS_PROFILE = "keys-scenario";
const NAMES = ["one", "two", "three"] as const;
type Name = (typeof NAMES)[number];
const NETWORK_REPORTS = [
  /WebSocket connection to .* failed/i,
  /WebSocket is closed before/i,
  /The connection to ws:\/\/.* was interrupted/i,
  /can.t establish a connection to the server/i,
  /the server responded with a status of 409 \(Conflict\)/i,
];

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project;
const sessions = {} as Record<Name, Session>;
const pageErrors: string[] = [];

/** The bytes the keys program says it read, in order, whatever reads they arrived in. */
function bytesReceived(screen: string): string {
  return screen
    .split("\n")
    .filter((line) => line.startsWith("IN "))
    .map((line) => line.slice(3).trim())
    .join(" ");
}

function watch(target: Page): Page {
  target.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  target.on("console", (message) => {
    if (message.type() !== "error") return;
    if (NETWORK_REPORTS.some((report) => report.test(message.text()))) return;
    if (!isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  return target;
}

function sessionItem(target: Page, name: string) {
  return target
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: name });
}

function terminalOf(target: Page, name: Name) {
  return target.locator(`[data-testid="terminal"][data-session="${sessions[name].id}"]`);
}

function tab(target: Page, name: string) {
  return target.getByRole("tab", { name: new RegExp(`scenario ${name}`) });
}

async function current(name: Name): Promise<Session> {
  return api<Session>(token, "GET", `/api/v1/sessions/${sessions[name].id}`);
}

async function expectProcessesUnchanged() {
  for (const name of NAMES) {
    const now = await current(name);
    expect(now.status, name).toBe("running");
    expect(now.process_id, name).toBe(sessions[name].process_id);
    expect(processAlive(now.process_id ?? 0), name).toBe(true);
  }
}

async function workspace(): Promise<Workspace> {
  return api<Workspace>(token, "GET", "/api/v1/workspace");
}

function groupsOf(node: LayoutNode): { tabs: string[]; active: string | null }[] {
  return node.type === "group" ? [{ tabs: node.tabs, active: node.active }] : node.children.flatMap(groupsOf);
}

function directions(node: LayoutNode): string[] {
  return node.type === "group" ? [] : [node.direction, ...node.children.flatMap(directions)];
}

async function typeIn(target: Page, name: Name, text: string) {
  await terminalOf(target, name).click();
  await target.keyboard.type(text);
  await target.keyboard.press("Enter");
}

async function moveTab(name: Name, group: number) {
  await tab(page, name).click({ button: "right" });
  await page.getByRole("menuitem", { name: `Move to group ${String(group)}` }).click();
  await expect(
    page
      .getByTestId("group")
      .nth(group - 1)
      .getByRole("tab", { name: new RegExp(`scenario ${name}`) }),
  ).toBeVisible();
}

async function openLayoutFromPalette(name: string) {
  await page.keyboard.press("ControlOrMeta+Shift+P");
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill(name);
  await expect(palette.getByRole("option").first()).toContainText(name);
  await palette.getByRole("combobox").press("Enter");
  await expect(page.getByText(`Opened the layout “${name}”.`)).toBeVisible();
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  page = watch(await context.newPage());
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `scenario-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# scenario\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo scenario",
    command: state().fixture,
    args: ["lines"],
  });
  await api(token, "POST", "/api/v1/agents", {
    id: KEYS_PROFILE,
    name: "Keys scenario",
    command: state().fixture,
    args: ["echo-keys"],
  });
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  for (const profile of [PROFILE, KEYS_PROFILE]) {
    await api(token, "DELETE", `/api/v1/agents/${profile}`).catch(() => undefined);
  }
  for (const saved of await api<{ id: string }[]>(token, "GET", "/api/v1/layouts")) {
    await api(token, "DELETE", `/api/v1/layouts/${saved.id}`).catch(() => undefined);
  }
  await api(token, "PATCH", "/api/v1/preferences", { terminal: { font_size: 13 } }).catch(() => undefined);
  const latest = await workspace();
  await api(token, "PUT", "/api/v1/workspace", {
    ...latest,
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

test("steps 1-23: tabs, groups, unread output, search, export, preferences, saved layouts, reopening and control", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  let storage: Awaited<ReturnType<BrowserContext["storageState"]>>;

  await test.step("1. create three sessions", async () => {
    for (const name of NAMES) {
      await page.getByRole("button", { name: `New session in ${project.name}` }).click();
      const dialog = page.getByRole("dialog", { name: "New session" });
      await dialog.getByText("Echo scenario").click();
      await dialog.getByLabel("Session name (optional)").fill(`scenario ${name}`);
      await dialog.getByRole("button", { name: "Start session" }).click();
      await expect(dialog).toBeHidden();
      const view = page.getByTestId("terminal");
      await expect(view).toHaveAttribute("data-phase", "live");
      const id = (await view.getAttribute("data-session")) ?? "";
      sessions[name] = await api<Session>(token, "GET", `/api/v1/sessions/${id}`);
      expect(sessions[name].name).toBe(`scenario ${name}`);
      await waitForScreen(token, id, (text) => text.includes("READY"));
    }
    await expect(page.getByTestId("group").nth(0).getByRole("tab")).toHaveCount(3);
  });

  await test.step("2. move between their tabs", async () => {
    for (const name of ["one", "two", "three", "one"] as const) {
      await tab(page, name).click();
      await expect(page.getByTestId("terminal")).toHaveAttribute("data-session", sessions[name].id);
      await expect(page.getByTestId("terminal")).toHaveAttribute("data-phase", "live");
    }
  });

  await test.step("3. their process IDs stay the same", expectProcessesUnchanged);

  await test.step("4. close a tab without stopping its session", async () => {
    await page.getByRole("button", { name: "Close tab scenario three (the session keeps running)" }).click();
    await expect(tab(page, "three")).toHaveCount(0);
    await expectProcessesUnchanged();
  });

  await test.step("5. reopen that session", async () => {
    await sessionItem(page, "scenario three").click();
    await expect(tab(page, "three")).toBeVisible();
    await expect(terminalOf(page, "three")).toHaveAttribute("data-phase", "live");
    expect(await screenText(token, sessions.three.id)).toContain("READY");
  });

  await test.step("6. split the workspace horizontally", async () => {
    await page.getByTestId("group").nth(0).getByRole("button", { name: "Split right" }).click();
    await expect(page.getByTestId("group")).toHaveCount(2);
    await expect.poll(async () => directions((await workspace()).layout.root)).toEqual(["horizontal"]);
  });

  await test.step("7. split it vertically", async () => {
    await page.getByTestId("group").nth(1).getByRole("button", { name: "Split down" }).click();
    await expect(page.getByTestId("group")).toHaveCount(3);
    await expect
      .poll(async () => directions((await workspace()).layout.root))
      .toEqual(["horizontal", "vertical"]);
  });

  await test.step("8. move tabs between groups", async () => {
    await moveTab("two", 2);
    await moveTab("three", 3);
    await expect
      .poll(async () => groupsOf((await workspace()).layout.root).map((group) => group.tabs))
      .toEqual([[sessions.one.id], [sessions.two.id], [sessions.three.id]]);
    await expectProcessesUnchanged();
  });

  await test.step("9. every session takes its own input and shows its own output", async () => {
    for (const name of NAMES) {
      await expect(terminalOf(page, name)).toHaveAttribute("data-phase", "live");
      await typeIn(page, name, `hello ${name}`);
    }
    for (const name of NAMES) {
      const screen = await waitForScreen(token, sessions[name].id, (text) =>
        text.includes(`LINE hello ${name}`),
      );
      for (const other of NAMES.filter((candidate) => candidate !== name)) {
        expect(screen).not.toContain(`hello ${other}`);
      }
    }
  });

  await test.step("10. output arrives in a session whose tab is closed", async () => {
    await page.getByRole("button", { name: "Close tab scenario three (the session keeps running)" }).click();
    await expect(tab(page, "three")).toHaveCount(0);
    await expect.poll(async () => (await current("three")).unread).toBe(false);
    await typeInto(token, sessions.three.id, "produced while hidden\r");
    // A terminal socket would count as a viewer and make this output seen, so read the export instead.
    await waitForOutput(token, sessions.three.id, "LINE produced while hidden");
  });

  await test.step("11. the session is marked as having new output", async () => {
    await expect(sessionItem(page, "scenario three").getByTestId("unread")).toBeVisible();
    expect((await current("three")).unread).toBe(true);
    await sessionItem(page, "scenario three").click();
    await expect(terminalOf(page, "three")).toHaveAttribute("data-phase", "live");
    await expect(sessionItem(page, "scenario three").getByTestId("unread")).toHaveCount(0);
    await expect.poll(async () => (await current("three")).unread).toBe(false);
  });

  await test.step("12. find text in the scrollback", async () => {
    await terminalOf(page, "three").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    const bar = page.getByTestId("terminal-search");
    await bar.getByRole("textbox", { name: "Find in terminal" }).fill("LINE produced while hidden");
    await expect(bar.getByTestId("search-count")).toHaveText("1 of 1");
    await bar.getByRole("textbox", { name: "Find in terminal" }).press("Escape");
    await expect(bar).toBeHidden();
  });

  await test.step("13. export the available output", async () => {
    await tab(page, "three").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Export output…" }).click();
    const dialog = page.getByRole("dialog", { name: "Export scenario three" });
    await dialog.getByText("Plain text (.txt)").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name: "Export" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^scenario-three-\d{4}-\d{2}-\d{2}-\d{4}\.txt$/);
    const content = readFileSync(await download.path(), "utf8");
    expect(content).toContain("LINE hello three");
    expect(content).toContain("LINE produced while hidden");
    expect(content).not.toContain("hello one");
  });

  await test.step("14. change the terminal settings", async () => {
    const before = await terminalOf(page, "one").getAttribute("data-size");
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Terminal" })
      .click();
    await settings.getByLabel("Font size").selectOption("16");
    await expect
      .poll(
        async () =>
          (await api<{ terminal: { font_size: number } }>(token, "GET", "/api/v1/preferences")).terminal
            .font_size,
      )
      .toBe(16);
    await settings.getByRole("button", { name: "Done" }).click();
    await expect.poll(() => terminalOf(page, "one").getAttribute("data-size")).not.toBe(before);
    await expectProcessesUnchanged();
  });

  await test.step("15. save a layout", async () => {
    await page.getByRole("button", { name: "Saved layouts" }).click();
    const dialog = page.getByRole("dialog", { name: "Saved layouts" });
    await dialog.getByRole("textbox", { name: "Name for the current layout" }).fill("Three groups");
    await dialog.getByRole("button", { name: "Save current layout" }).click();
    await expect(dialog.getByTestId("saved-layout")).toContainText("3 groups · 3 tabs");
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  await test.step("16. open another layout", async () => {
    await api(token, "POST", "/api/v1/layouts", {
      name: "Only one",
      layout: {
        root: { type: "group", id: "group-1", tabs: [sessions.one.id], active: sessions.one.id },
        focused_group: "group-1",
        maximized_group: null,
      },
    });
    await page.getByRole("button", { name: "Saved layouts" }).click();
    const dialog = page.getByRole("dialog", { name: "Saved layouts" });
    await expect(dialog.getByTestId("saved-layout").filter({ hasText: "Only one" })).toContainText(
      "1 group · 1 tab",
    );
    await dialog.getByRole("button", { name: "Done" }).click();
    await openLayoutFromPalette("Only one");
    await expect(page.getByTestId("group")).toHaveCount(1);
    await expect(page.getByTestId("terminal")).toHaveAttribute("data-session", sessions.one.id);
    await expectProcessesUnchanged();
  });

  await test.step("17. restore the first layout", async () => {
    await openLayoutFromPalette("Three groups");
    await expect(page.getByTestId("group")).toHaveCount(3);
    for (const name of NAMES) await expect(terminalOf(page, name)).toHaveAttribute("data-phase", "live");
    await expect
      .poll(async () => groupsOf((await workspace()).layout.root).map((group) => group.tabs))
      .toEqual([[sessions.one.id], [sessions.two.id], [sessions.three.id]]);
    await expectProcessesUnchanged();
  });

  await test.step("18. close the browser", async () => {
    storage = await context.storageState();
    await context.close();
    for (const name of NAMES) await expect.poll(async () => (await current(name)).live?.clients).toBe(0);
    await expectProcessesUnchanged();
    await typeInto(token, sessions.two.id, "typed while no browser was open\r");
    await waitForScreen(token, sessions.two.id, (text) =>
      text.includes("LINE typed while no browser was open"),
    );
  });

  await test.step("19. reopen the browser", async () => {
    context = await browser.newContext({ storageState: storage, viewport: { width: 1400, height: 900 } });
    page = watch(await context.newPage());
    await page.goto(state().url);
  });

  await test.step("20. the workspace and the processes are restored", async () => {
    await expect(page.getByTestId("group")).toHaveCount(3);
    for (const name of NAMES) await expect(terminalOf(page, name)).toHaveAttribute("data-phase", "live");
    await expectProcessesUnchanged();
    for (const name of NAMES) {
      expect(await screenText(token, sessions[name].id)).toContain(`LINE hello ${name}`);
    }
    expect(await screenText(token, sessions.two.id)).toContain("LINE typed while no browser was open");
    const preferences = await api<{ terminal: { font_size: number } }>(token, "GET", "/api/v1/preferences");
    expect(preferences.terminal.font_size).toBe(16);
  });

  await test.step("21-22. a second browser watches until it takes control, and control is exclusive", async () => {
    const otherContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    try {
      const other = watch(await otherContext.newPage());
      await other.goto(signInLink());
      const theirs = terminalOf(other, "one");
      await expect(theirs).toHaveAttribute("data-phase", "live");
      await expect(theirs).toHaveAttribute("data-controller", "false");
      await expect(terminalOf(page, "one")).toHaveAttribute("data-controller", "true");
      await theirs.click();
      await other.keyboard.type("refused");
      await expect(other.getByText("This window is view-only. Take control to type.").first()).toBeVisible();

      await other.getByRole("button", { name: "Take control" }).first().click();
      await expect(theirs).toHaveAttribute("data-controller", "true");
      await expect(terminalOf(page, "one")).toHaveAttribute("data-controller", "false");
      await typeIn(other, "one", "from the second browser");
      await typeIn(page, "one", "ignored in the first browser");
      const screen = await waitForScreen(token, sessions.one.id, (text) =>
        text.includes("LINE from the second browser"),
      );
      expect(screen).not.toContain("refused");
      expect(screen).not.toContain("ignored in the first browser");

      await page.getByRole("button", { name: "Take control" }).first().click();
      await expect(terminalOf(page, "one")).toHaveAttribute("data-controller", "true");
      await expect(theirs).toHaveAttribute("data-controller", "false");
    } finally {
      await otherContext.close();
    }
  });

  await test.step("23. shortcuts work with the focus in a CLI, and the CLI keeps its own keys", async () => {
    const keys = await api<Session>(token, "POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: KEYS_PROFILE,
      name: "scenario keys",
      cols: 100,
      rows: 30,
    });
    await sessionItem(page, "scenario keys").click();
    const view = page.locator(`[data-testid="terminal"][data-session="${keys.id}"]`);
    await expect(view).toHaveAttribute("data-phase", "live");
    await waitForScreen(token, keys.id, (text) => text.includes("READY"));
    await view.click();

    await page.keyboard.press("Control+C");
    await page.keyboard.press("Control+R");
    await page.keyboard.press("Alt+B");
    // The program prints the bytes of each read; keys typed quickly can arrive in one read.
    await waitForScreen(token, keys.id, (text) => bytesReceived(text) === "03 12 1b 62");

    await page.keyboard.press("ControlOrMeta+Shift+P");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await palette.getByRole("combobox").press("Escape");
    await expect(palette).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.getByTestId("terminal-search")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("terminal-search")).toBeHidden();

    await view.click();
    await page.keyboard.press("x");
    const screen = await waitForScreen(token, keys.id, (text) => bytesReceived(text).endsWith(" 78"));
    expect(bytesReceived(screen)).toBe("03 12 1b 62 78");
    expect((await api<Session>(token, "GET", `/api/v1/sessions/${keys.id}`)).status).toBe("running");
    await expectProcessesUnchanged();
  });
});

test("steps 24-25: a v0.1.0 database is upgraded without losing a project or an agent", async ({
  browser,
}) => {
  const home = mkdtempSync(join(state().home, "v0.1.0-"));
  copyFileSync(
    join(root, "crates", "bridge-storage", "tests", "fixtures", "v0.1.0.db"),
    join(home, "agent-bridge.db"),
  );
  const port = await freePort();
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_BRIDGE_HOME: home };
  delete env.AGENT_BRIDGE_PORT;
  const run = (args: string[]) => {
    const result = spawnSync(state().agentBridge, args, { env, encoding: "utf8", timeout: 60_000 });
    if (result.status !== 0)
      throw new Error(`agent-bridge ${args.join(" ")} failed: ${result.stderr}${result.stdout}`);
    return result.stdout;
  };
  run(["start", "--port", String(port)]);
  const upgraded = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  try {
    await test.step("24. the daemon upgrades the v0.1.0 database and keeps a copy of it", () => {
      const backups = readdirSync(home).filter((file) =>
        /^agent-bridge\.db\.schema-1\.\d+\.backup$/.test(file),
      );
      expect(backups).toHaveLength(1);
    });

    await test.step("25. no project, agent or session was lost", async () => {
      const link = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(
        run(["--no-browser", "--port", String(port)]),
      )?.[1];
      if (!link) throw new Error("no sign-in link");
      const view = watch(await upgraded.newPage());
      await view.goto(link);
      const sidebar = view.getByRole("complementary", { name: "Projects" });
      await expect(sidebar.getByRole("button", { name: /^alpha app( \d+)?$/ })).toBeVisible();
      const zeta = sidebar.getByRole("button", { name: /^Zeta service( \d+)?$/ });
      await expect(zeta).toHaveAttribute("aria-expanded", "false");
      await zeta.click();
      await expect(zeta).toHaveAttribute("aria-expanded", "true");
      for (const name of ["first", "second", "third"]) {
        await expect(sidebar.getByTestId("session-item").filter({ hasText: name })).toHaveCount(1);
      }
      await expect(view.getByTestId("group")).toHaveCount(4);
      await view.getByRole("button", { name: "Settings" }).click();
      const settings = view.getByRole("dialog", { name: "Settings" });
      await settings
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Agents" })
        .click();
      await expect(settings.getByTestId("agent-row")).toHaveCount(6);
      for (const name of ["Codex", "Claude Code", "OpenCode", "Gemini CLI", "Antigravity", "Line echo"]) {
        await expect(settings.getByTestId("agent-row").filter({ hasText: name })).toHaveCount(1);
      }
      const bearer = await browserToken(view);
      const profiles = await view.evaluate(async (value) => {
        const response = await fetch("/api/v1/agents", { headers: { Authorization: `Bearer ${value}` } });
        return (await response.json()) as { id: string; args: string[]; env: Record<string, null> }[];
      }, bearer);
      const custom = profiles.find((profile) => profile.id === "line-echo");
      expect(custom?.args).toEqual(["lines"]);
      expect(custom?.env).toEqual({ FIXTURE_MODE: null });
      const preferences = await view.evaluate(async (value) => {
        const response = await fetch("/api/v1/preferences", {
          headers: { Authorization: `Bearer ${value}` },
        });
        return (await response.json()) as { terminal: { font_size: number; scrollback_lines: number } };
      }, bearer);
      expect(preferences.terminal.font_size).toBe(15);
      expect(preferences.terminal.scrollback_lines).toBe(10_000);
    });
  } finally {
    await upgraded.close();
    run(["stop", "--yes"]);
  }
});

test("the scenario pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
