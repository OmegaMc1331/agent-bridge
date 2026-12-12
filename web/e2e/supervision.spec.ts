import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, type Locator, type Page, expect, test } from "@playwright/test";

import { api, cli, git, signInLink, state } from "./env";
import { browserToken, typeInto } from "./terminal";
import { errorReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Project {
  id: string;
  path: string;
}

interface Session {
  id: string;
  name: string;
  status: string;
  worktree_id: string | null;
}

interface Worktree {
  id: string;
  name: string;
  branch: string | null;
  main: boolean;
}

interface Operation {
  id: string;
  state: string;
  worktree_id: string | null;
  error: string | null;
}

interface SupervisionEvent {
  sequence: number;
  kind: string;
  category: string;
  severity: string;
  project_id: string | null;
  session_id: string | null;
  worktree_id: string | null;
  summary: string;
  subject: string | null;
}

interface Execution {
  number: number;
  state: string;
  stop_reason: string | null;
  exit_code: number | null;
}

interface AppNotification {
  id: string;
  kind: string;
  session_id: string | null;
  title: string;
  read_at: number | null;
}

const windows = process.platform === "win32";
const SHELL = windows
  ? {
      command: "powershell",
      args: ["-NoLogo", "-NoProfile", "-NoExit", "-Command", "function prompt { 'PS> ' }"],
      later: (text: string) => `Start-Sleep -Seconds 3; '${text}'\r`,
      write: (file: string) => `Set-Content -Encoding ascii -Path ${file} -Value 'changed'\r`,
      exit: (code: number) => `exit ${code}\r`,
    }
  : {
      command: "sh",
      args: [] as string[],
      later: (text: string) => `sleep 3; echo '${text}'\n`,
      write: (file: string) => `echo changed > ${file}\n`,
      exit: (code: number) => `exit ${code}\n`,
    };
const IDENTITY = {
  GIT_AUTHOR_NAME: "Agent Bridge Tests",
  GIT_AUTHOR_EMAIL: "tests@agent-bridge.invalid",
  GIT_COMMITTER_NAME: "Agent Bridge Tests",
  GIT_COMMITTER_EMAIL: "tests@agent-bridge.invalid",
  GIT_TERMINAL_PROMPT: "0",
};
// Typed into a terminal and printed by it; never allowed in events,
// notifications or exports.
const SECRET = "AB-SECRET-e2e-7f3c91";

type Name = "main" | "api" | "spin";

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project;
let shellProfile = "";
let spinProfile = "";
const worktrees = {} as Record<Name, Worktree>;
const sessions = {} as Record<Name, Session>;
const names = {} as Record<Name, string>;
const pageErrors: string[] = [];

function watch(target: Page): Page {
  target.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  return target;
}

async function events(query = ""): Promise<SupervisionEvent[]> {
  const page = await api<{ events: SupervisionEvent[] }>(
    token,
    "GET",
    `/api/v1/supervision/events?project_id=${project.id}&limit=500${query}`,
  );
  return page.events;
}

async function hasEvent(kind: string, name: Name): Promise<boolean> {
  return (await events(`&session_id=${sessions[name].id}`)).some((event) => event.kind === kind);
}

async function runs(name: Name): Promise<Execution[]> {
  return api<Execution[]>(token, "GET", `/api/v1/supervision/sessions/${sessions[name].id}/executions`);
}

async function notifications(): Promise<AppNotification[]> {
  const page = await api<{ notifications: AppNotification[] }>(
    token,
    "GET",
    "/api/v1/notifications?limit=200",
  );
  const ours = new Set(Object.values(sessions).map((session) => session.id));
  return page.notifications.filter((item) => item.session_id !== null && ours.has(item.session_id));
}

async function projectSessions(): Promise<Session[]> {
  const all = await api<Session[]>(token, "GET", "/api/v1/sessions");
  return all.filter((session) => Object.values(sessions).some((known) => known.id === session.id));
}

function view(target: Page, name: "Terminals" | "Supervision" | "Activity"): Locator {
  return target.getByRole("radiogroup", { name: "View" }).getByRole("radio", { name });
}

function supervisionRow(target: Page, name: Name): Locator {
  return target.getByTestId("supervision-row").filter({ hasText: names[name] });
}

async function palette(target: Page, title: string) {
  await target.keyboard.press("ControlOrMeta+Shift+P");
  const dialog = target.getByTestId("command-palette");
  await dialog.getByRole("combobox").fill(title);
  await expect(dialog.getByRole("option").first()).toContainText(title);
  await dialog.getByRole("combobox").press("Enter");
}

async function newWorktree(branch: string, folder: string): Promise<Worktree> {
  const started = await api<Operation>(token, "POST", `/api/v1/projects/${project.id}/worktrees`, {
    mode: "new_branch",
    branch,
    path: folder,
  });
  let operation = started;
  await expect
    .poll(
      async () => {
        operation = await api<Operation>(token, "GET", `/api/v1/git/operations/${started.id}`);
        return operation.state;
      },
      { timeout: 30_000 },
    )
    .not.toBe("running");
  expect(operation.state, operation.error ?? "").toBe("succeeded");
  return api<Worktree>(token, "GET", `/api/v1/worktrees/${operation.worktree_id}`);
}

async function startSession(name: Name, profile: string, title: string): Promise<Session> {
  names[name] = title;
  const session = await api<Session>(token, "POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: profile,
    worktree_id: worktrees[name].id,
    name: title,
    cols: 100,
    rows: 30,
  });
  expect(session.status).toBe("running");
  return session;
}

async function expectAccessible(target: Page, include: string) {
  const results = await new AxeBuilder({ page: target }).include(include).analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} (${node.failureSummary ?? ""})`).join("; ")}`,
    ),
  ).toEqual([]);
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page = watch(await context.newPage());
  await page.goto(signInLink());
  await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  token = await browserToken(page);
  const repo = join(state().home, `supervision-${browserName}`);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "--quiet"]);
  writeFileSync(join(repo, "README.md"), `# supervision ${browserName}\n`);
  writeFileSync(join(repo, ".gitattributes"), "* -text\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "--quiet", "-m", "Initial commit"]);
  shellProfile = `supervision-shell-${browserName}`;
  spinProfile = `supervision-spin-${browserName}`;
  await api(token, "POST", "/api/v1/agents", {
    id: shellProfile,
    name: "Supervised shell",
    command: SHELL.command,
    args: SHELL.args,
    env: IDENTITY,
  });
  await api(token, "POST", "/api/v1/agents", {
    id: spinProfile,
    name: "Busy fixture",
    command: state().fixture,
    args: ["spin", "0", "600"],
    env: {},
  });
  project = { id: "", path: repo };
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (project?.id) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  for (const profile of [shellProfile, spinProfile]) {
    await api(token, "DELETE", `/api/v1/agents/${profile}`).catch(() => undefined);
  }
  const rules = await api<{ id: string; builtin: boolean }[]>(
    token,
    "GET",
    "/api/v1/notification-rules",
  ).catch(() => []);
  for (const rule of rules.filter((item) => !item.builtin)) {
    await api(token, "DELETE", `/api/v1/notification-rules/${rule.id}`).catch(() => undefined);
  }
  await api(token, "POST", "/api/v1/notifications/read").catch(() => undefined);
  const latest = await api<Record<string, unknown>>(token, "GET", "/api/v1/workspace").catch(() => null);
  if (latest) {
    await api(token, "PUT", "/api/v1/workspace", {
      ...latest,
      layout: {
        root: { type: "group", id: "group-1", tabs: [], active: null },
        focused_group: "group-1",
        maximized_group: null,
      },
      selected_project: null,
      recent_sessions: [],
    }).catch(() => undefined);
  }
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("steps 1-26: supervision of three agents across browser and daemon restarts", async ({
  browser,
  browserName,
}) => {
  test.setTimeout(480_000);

  await test.step("1. import a repository", async () => {
    await page.getByRole("button", { name: "Import repository" }).click();
    const dialog = page.getByRole("dialog", { name: "Import a local repository" });
    const pathInput = dialog.getByLabel("Folder path");
    await expect(pathInput).not.toHaveValue("");
    await pathInput.fill(project.path);
    await pathInput.press("Enter");
    await dialog.getByRole("button", { name: "Import this folder" }).click();
    await expect(dialog).toBeHidden();
    const projects = await api<Project[]>(token, "GET", "/api/v1/projects");
    const normalized = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    const imported = projects.find((candidate) => normalized(candidate.path) === normalized(project.path));
    if (!imported) throw new Error("the repository was not imported");
    project = imported;
  });

  await test.step("2. three working trees", async () => {
    const list = await api<{ worktrees: Worktree[] }>(
      token,
      "GET",
      `/api/v1/projects/${project.id}/worktrees`,
    );
    const main = list.worktrees.find((item) => item.main);
    if (!main) throw new Error("no main working tree");
    worktrees.main = main;
    worktrees.api = await newWorktree("feature/api", join(state().home, `supervision-${browserName}-api`));
    worktrees.spin = await newWorktree("feature/spin", join(state().home, `supervision-${browserName}-spin`));
    expect(new Set(Object.values(worktrees).map((tree) => tree.id)).size).toBe(3);
  });

  await test.step("3. one agent session in each working tree", async () => {
    sessions.main = await startSession("main", shellProfile, "main shell");
    sessions.api = await startSession("api", shellProfile, "=2+3 api shell");
    sessions.spin = await startSession("spin", spinProfile, "busy fixture");
  });

  await test.step("4. the supervision view lists the three sessions", async () => {
    await palette(page, "Show supervision");
    await expect(view(page, "Supervision")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("supervision-view")).toBeVisible();
    for (const name of ["main", "api", "spin"] as const) {
      await expect(supervisionRow(page, name)).toHaveCount(1);
    }
  });

  await test.step("5. each session shows its process, terminal activity and an unknown agent state", async () => {
    for (const name of ["main", "api", "spin"] as const) {
      const row = supervisionRow(page, name);
      await expect(row).toContainText("Running");
      await expect(row).toContainText("Unknown");
      await expect(row).toContainText("#1");
    }
    await expect(supervisionRow(page, "api")).toContainText("feature/api");
  });

  await test.step("6. CPU and memory are measured for the busy session", async () => {
    const row = supervisionRow(page, "spin");
    await expect(row.getByRole("cell").nth(3)).toHaveText(/^\d+(\.\d)?%/, { timeout: 30_000 });
    await expect(row.getByRole("cell").nth(4)).toHaveText(/\d+(\.\d)? (KiB|MiB|GiB)/);
    await row.click();
    const detail = page.getByTestId("supervision-detail");
    await expect(detail).toContainText("busy fixture");
    await expect(detail.getByRole("img", { name: /CPU \(% of one core\)/ })).toBeVisible({ timeout: 30_000 });
    await expectAccessible(page, '[data-testid="supervision-view"]');
  });

  await test.step("7. output nobody is viewing is reported", async () => {
    await typeInto(token, sessions.main.id, SHELL.later(`later ${SECRET}`));
    await expect.poll(() => hasEvent("terminal_unread", "main"), { timeout: 30_000 }).toBe(true);
    await expect(supervisionRow(page, "main").getByLabel("Unread output")).toBeVisible({ timeout: 15_000 });
  });

  await test.step("8. it appears in the notification center", async () => {
    await expect(page.getByTestId("unread-notifications")).toBeVisible();
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notifications" });
    await expect(center.getByTestId("notification").filter({ hasText: "main shell" }).first()).toBeVisible();
    await expectAccessible(page, '[data-testid="notification-center"]');
    await page.keyboard.press("Escape");
    await expect(center).toBeHidden();
  });

  await test.step("9. a file changed in a working tree is a Git event of that working tree", async () => {
    await typeInto(token, sessions.api.id, SHELL.write("notes.txt"));
    await expect
      .poll(
        async () =>
          (await events(`&category=git&worktree_id=${worktrees.api.id}`)).some(
            (event) => event.kind === "git_status_changed",
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    const change = (await events(`&category=git&worktree_id=${worktrees.api.id}`)).find(
      (event) => event.kind === "git_status_changed",
    );
    expect(change?.session_id, "a Git change names the working tree, not an agent").toBeNull();
    await view(page, "Activity").click();
    await page.getByRole("group", { name: "Categories" }).getByRole("button", { name: "Git" }).click();
    await expect(
      page.getByTestId("activity-event").filter({ hasText: worktrees.api.name }).first(),
    ).toBeVisible();
    await expectAccessible(page, '[data-testid="activity-view"]');
    await page.getByRole("group", { name: "Categories" }).getByRole("button", { name: "Git" }).click();
  });

  await test.step("10. a CPU rule is added in the settings", async () => {
    await palette(page, "Open notification settings");
    const settings = page.getByTestId("supervision-settings");
    await expect(settings).toBeVisible();
    await settings.getByRole("button", { name: "Add" }).click();
    const form = settings.getByRole("form", { name: "New notification rule" });
    await form.getByRole("combobox", { name: "When" }).selectOption("cpu_above");
    await form.getByRole("button", { name: "Add rule" }).click();
    await expect(form).toBeHidden();
    const rule = settings
      .getByTestId("rule")
      .filter({ hasText: "CPU above 200% for 30 s" })
      .filter({
        has: page.getByRole("button", { name: /^Delete the rule/ }),
      });
    await expect(rule).toHaveCount(1);
    await rule.getByRole("spinbutton").nth(0).fill("30");
    await rule.getByRole("spinbutton").nth(0).press("Tab");
    await expect(settings.getByTestId("rule").filter({ hasText: "CPU above 30% for 30 s" })).toHaveCount(1);
    const edited = settings.getByTestId("rule").filter({ hasText: "CPU above 30% for 30 s" });
    await edited.getByRole("spinbutton").nth(1).fill("4");
    await edited.getByRole("spinbutton").nth(1).press("Tab");
    await expect(settings.getByTestId("rule").filter({ hasText: "CPU above 30% for 4 s" })).toHaveCount(1);
    await expectAccessible(page, '[data-testid="supervision-settings"]');
    await page.keyboard.press("Escape");
  });

  await test.step("11. the busy session crosses the threshold and is notified", async () => {
    await expect
      .poll(async () => (await notifications()).some((item) => item.kind === "cpu_threshold_exceeded"), {
        timeout: 60_000,
      })
      .toBe(true);
    expect(await hasEvent("cpu_threshold_exceeded", "spin")).toBe(true);
  });

  await test.step("12. a normal exit", async () => {
    await typeInto(token, sessions.api.id, SHELL.exit(0));
    await expect.poll(async () => (await runs("api"))[0]?.state, { timeout: 30_000 }).toBe("exited");
    expect((await runs("api"))[0]).toMatchObject({ exit_code: 0, stop_reason: "process_exit" });
  });

  await test.step("13. an exit with an error", async () => {
    await typeInto(token, sessions.main.id, SHELL.exit(3));
    await expect.poll(async () => (await runs("main"))[0]?.state, { timeout: 30_000 }).toBe("exited");
    expect((await runs("main"))[0]).toMatchObject({ exit_code: 3, stop_reason: "process_exit" });
  });

  await test.step("14. the two exits are told apart and only the unexpected one is notified", async () => {
    const exitsOf = async () =>
      (await events("&category=process")).filter((event) => event.kind === "session_exited");
    await expect
      .poll(async () => new Set((await exitsOf()).map((event) => event.session_id)))
      .toEqual(new Set([sessions.api.id, sessions.main.id]));
    await expect
      .poll(async () =>
        (await notifications()).some(
          (item) => item.session_id === sessions.main.id && item.kind === "session_exited",
        ),
      )
      .toBe(true);
    const exits = await exitsOf();
    const clean = exits.find((event) => event.session_id === sessions.api.id);
    const failed = exits.find((event) => event.session_id === sessions.main.id);
    expect(clean?.severity).toBe("info");
    expect(failed?.severity).toBe("warning");
    const exitNotices = (await notifications()).filter((item) => item.kind === "session_exited");
    expect(exitNotices.map((item) => item.session_id)).toEqual([sessions.main.id]);
    await view(page, "Supervision").click();
    await expect(supervisionRow(page, "main")).toContainText("Exited with code 3");
    await expect(supervisionRow(page, "api")).not.toContainText("Exited with code 0");
  });

  let storage: Awaited<ReturnType<BrowserContext["storageState"]>>;
  let lastSeen = 0;
  await test.step("15. the browser is closed", async () => {
    lastSeen = Math.max(...(await events()).map((event) => event.sequence));
    storage = await context.storageState();
    await context.close();
  });

  await test.step("16. events are still recorded without a browser", async () => {
    await api(token, "POST", `/api/v1/sessions/${sessions.spin.id}/stop`);
    await expect.poll(async () => (await runs("spin"))[0]?.state, { timeout: 30_000 }).toBe("exited");
    expect((await runs("spin"))[0]?.stop_reason).toBe("user_stop");
    // The run is saved first; its event follows through the journal's writer.
    await expect
      .poll(async () =>
        (await events()).filter((event) => event.sequence > lastSeen).map((event) => event.kind),
      )
      .toEqual(expect.arrayContaining(["session_stopping", "session_exited"]));
  });

  await test.step("17. the browser is opened again", async () => {
    context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: storage,
      acceptDownloads: true,
    });
    page = watch(await context.newPage());
    await page.goto(state().url);
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  });

  await test.step("18. the timeline holds what happened while it was closed", async () => {
    await palette(page, "Show activity");
    // Before any filter: the page opened after these events, and live events
    // that arrived since must not stand in for the timeline. The timeline
    // shows every project, and other runs of this scenario use the same
    // names, so rows are found by sequence.
    const ours = await events();
    const stopped = ours.find(
      (event) =>
        event.sequence > lastSeen && event.kind === "session_exited" && event.session_id === sessions.spin.id,
    );
    const started = ours.find(
      (event) => event.kind === "session_started" && event.session_id === sessions.main.id,
    );
    const row = (event: SupervisionEvent | undefined) =>
      page.locator(`[data-testid="activity-event"][data-sequence="${event?.sequence}"]`);
    await expect(row(stopped)).toContainText("Stopped by the user");
    await expect(row(started)).toContainText("Started");
    await page.getByRole("combobox", { name: "Session" }).selectOption(sessions.spin.id);
    await expect(
      page.getByTestId("activity-event").filter({ hasText: "Stopped by the user" }).first(),
    ).toBeVisible();
    await page.getByRole("combobox", { name: "Session" }).selectOption("");
  });

  await test.step("19. unread notifications are kept", async () => {
    await expect(page.getByTestId("unread-notifications")).toBeVisible();
    const unread = (await notifications()).filter((item) => item.read_at === null);
    expect(unread.length).toBeGreaterThan(0);
  });

  await test.step("20. a notification opens its session without creating one", async () => {
    const before = (await projectSessions()).map((session) => session.id).sort();
    await page.getByRole("button", { name: /^Notifications/ }).click();
    const center = page.getByRole("dialog", { name: "Notifications" });
    const failure = center
      .getByTestId("notification")
      .filter({ hasText: "main shell" })
      .filter({ hasText: /code 3/ });
    await failure.getByRole("button").first().click();
    await expect(view(page, "Terminals")).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(`[data-testid="terminal"][data-session="${sessions.main.id}"]`)).toBeVisible();
    expect((await projectSessions()).map((session) => session.id).sort()).toEqual(before);
    const opened = (await notifications()).find(
      (item) => item.kind === "session_exited" && item.session_id === sessions.main.id,
    );
    expect(opened?.read_at).not.toBeNull();
  });

  await test.step("21. the session is restarted on purpose", async () => {
    await palette(page, "Restart session");
    await expect.poll(async () => (await runs("main")).length, { timeout: 30_000 }).toBe(2);
  });

  await test.step("22. its history shows two runs", async () => {
    const history = await runs("main");
    expect(history[0]).toMatchObject({ number: 2, state: "running" });
    expect(history[1]).toMatchObject({ number: 1, state: "exited", exit_code: 3 });
    await palette(page, "Show execution history");
    const detail = page.getByTestId("supervision-detail");
    await expect(detail.getByTestId("run-row")).toHaveCount(2);
    await expect(detail.getByTestId("run-row").nth(1)).toContainText("Exited with code 3");
  });

  let exported: SupervisionEvent[] = [];
  await test.step("23. the activity is exported as JSON", async () => {
    await view(page, "Activity").click();
    await page.getByRole("button", { name: "Export the activity" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Export as JSON" }).click();
    const file = await (await download).path();
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(SECRET);
    exported = (JSON.parse(text) as { events: SupervisionEvent[] }).events;
    const kinds = new Set(exported.map((event) => event.kind));
    for (const kind of ["session_started", "session_exited", "terminal_unread", "git_status_changed"]) {
      expect(kinds.has(kind), kind).toBe(true);
    }
  });

  await test.step("24. and as CSV, safe to open in a spreadsheet", async () => {
    await page.getByRole("button", { name: "Export the activity" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Export as CSV" }).click();
    const text = readFileSync(await (await download).path(), "utf8");
    expect(text).not.toContain(SECRET);
    expect(text.split("\n")[0]).toContain("sequence");
    expect(text).toContain("'=2+3 api shell");
    expect(text).not.toMatch(/(^|,)"?=2\+3/m);
  });

  await test.step("25. the daemon is restarted", async () => {
    await context.close();
    cli(["stop", "--yes"]);
    cli(["start", "--port", String(state().port)]);
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: storage });
    page = watch(await context.newPage());
    await page.goto(state().url);
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  });

  await test.step("26. events, runs and notifications were kept", async () => {
    const after = await events();
    // The export holds every project of the daemon, which other specs share.
    const ours = exported.filter((event) => event.project_id === project.id);
    expect(ours.length).toBeGreaterThan(10);
    for (const event of ours) {
      expect(
        after.some((kept) => kept.sequence === event.sequence && kept.kind === event.kind),
        `${event.kind} ${event.sequence}`,
      ).toBe(true);
    }
    const history = await runs("main");
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ number: 2, state: "exited", stop_reason: "daemon_shutdown" });
    expect((await notifications()).some((item) => item.kind === "cpu_threshold_exceeded")).toBe(true);
    await palette(page, "Show supervision");
    await expect(supervisionRow(page, "main")).toContainText("#2");
  });
});

// SUP-16: what the browser allows changes where notifications appear, never
// whether the notification center works.
test("desktop notifications follow the browser's permission", async ({
  browser,
  browserName,
  playwright,
}) => {
  test.setTimeout(120_000);
  const signedIn = await context.storageState();
  const center = (target: Page) => target.getByRole("dialog", { name: "Notifications" });
  // Playwright's Chromium headless shell reports Notification.permission as
  // "denied" even when the permission is granted, which no browser a person
  // uses does; Chromium itself, in its headless mode, reports it as they do.
  const real =
    browserName === "chromium"
      ? await playwright.chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chromium" })
      : browser;
  async function open(options: Parameters<typeof browser.newContext>[0], script?: () => void) {
    const opened = await real.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: signedIn,
      ...options,
    });
    if (script) await opened.addInitScript(script);
    const target = watch(await opened.newPage());
    await target.goto(state().url);
    await expect(target.getByRole("complementary", { name: "Projects" })).toBeVisible();
    await target.getByRole("button", { name: /^Notifications/ }).click();
    await expect(center(target).getByTestId("notification").first()).toBeVisible();
    return { opened, target };
  }

  await test.step("a browser without notifications keeps them in the list", async () => {
    const { opened, target } = await open({}, () => {
      delete (window as { Notification?: unknown }).Notification;
    });
    await expect(center(target).getByTestId("desktop-status")).toContainText(
      "cannot show desktop notifications here",
    );
    await expectAccessible(target, '[data-testid="notification-center"]');
    await opened.close();
  });

  test.skip(browserName !== "chromium", "Playwright grants and refuses notifications in Chromium only");

  await test.step("allowed, they appear on the desktop while the page is out of view", async () => {
    const { opened, target } = await open({ permissions: ["notifications"] }, () => {
      // The page counts as out of view; desktop notifications are recorded.
      document.hasFocus = () => false;
      const Real = window.Notification;
      const shown: { title: string; body?: string; tag?: string }[] = [];
      class Recorded extends Real {
        constructor(title: string, options?: NotificationOptions) {
          super(title, options);
          shown.push({ title, body: options?.body, tag: options?.tag });
        }
      }
      Object.defineProperty(Recorded, "permission", { get: () => Real.permission });
      Object.defineProperty(window, "agentBridgeShown", { value: shown });
      window.Notification = Recorded;
    });
    const status = center(target).getByTestId("desktop-status");
    await expect(status).toContainText("Desktop notifications are off");
    await status.getByRole("button", { name: "Turn on" }).click();
    await expect(status).toContainText("appear when this tab is not in view");
    const failing = `desktop-${browserName}`;
    await api(token, "POST", "/api/v1/agents", {
      id: failing,
      name: "Failing fixture",
      command: state().fixture,
      args: ["exit", "7"],
      env: {},
    });
    const session = await api<Session>(token, "POST", "/api/v1/sessions", {
      project_id: project.id,
      profile_id: failing,
      name: "desktop check",
      cols: 80,
      rows: 24,
    });
    // The fixture prints a line before it exits. When the daemon announces that
    // line as unread (usually 250 ms after it) before it handles the exit, "New
    // output not yet viewed" is notified too, rightly: nobody saw it. Only the
    // exit is checked here.
    await expect
      .poll(async () =>
        (
          await target.evaluate(
            () =>
              (window as unknown as { agentBridgeShown: { title: string; body?: string }[] })
                .agentBridgeShown,
          )
        ).filter((shown) => shown.body === "Process exited with code 7"),
      )
      .toEqual([expect.objectContaining({ title: "desktop check", body: "Process exited with code 7" })]);
    await expect(
      center(target)
        .getByTestId("notification")
        .filter({ hasText: "desktop check" })
        .filter({ hasText: "Process exited with code 7" }),
    ).toBeVisible();
    await api(token, "DELETE", `/api/v1/sessions/${session.id}`).catch(() => undefined);
    await api(token, "DELETE", `/api/v1/agents/${failing}`).catch(() => undefined);
    await opened.close();
  });

  await test.step("refused, the center says so and keeps working", async () => {
    const refused = await real.newContext({
      viewport: { width: 1440, height: 900 },
      storageState: signedIn,
    });
    const blocked = watch(await refused.newPage());
    // Playwright can grant a permission but not refuse one; the browser can.
    const cdp = await refused.newCDPSession(blocked);
    const { targetInfo } = await cdp.send("Target.getTargetInfo");
    await cdp.send("Browser.setPermission", {
      permission: { name: "notifications" },
      setting: "denied",
      origin: new URL(state().url).origin,
      browserContextId: targetInfo.browserContextId,
    });
    await blocked.goto(state().url);
    await blocked.getByRole("button", { name: /^Notifications/ }).click();
    await expect(center(blocked).getByTestId("desktop-status")).toContainText("blocks notifications");
    await expect(center(blocked).getByTestId("notification").first()).toBeVisible();
    await center(blocked).getByRole("button", { name: "Mark all read" }).click();
    await expect(blocked.getByTestId("unread-notifications")).toBeHidden();
    await refused.close();
  });

  await api(token, "PATCH", "/api/v1/preferences", { supervision: { desktop_notifications: false } });
  if (real !== browser) await real.close();
});

// EXT-14: several tabs show at most one desktop notification, and none while
// any of them is in view; every visible tab shows its toast.
test("tabs agree on where a notification appears", async ({ browserName, playwright }) => {
  test.skip(browserName !== "chromium", "Playwright grants notifications in Chromium only");
  test.setTimeout(120_000);
  const signedIn = await context.storageState();
  const real = await playwright.chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "chromium",
  });
  const shared = await real.newContext({
    viewport: { width: 1280, height: 800 },
    storageState: signedIn,
    permissions: ["notifications"],
  });
  await shared.addInitScript(() => {
    let inView = true;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (inView ? "visible" : "hidden"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => !inView });
    document.hasFocus = () => inView;
    const Real = window.Notification;
    const shown: string[] = [];
    class Recorded extends Real {
      constructor(title: string, options?: NotificationOptions) {
        super(title, options);
        shown.push(options?.body ?? title);
      }
    }
    Object.defineProperty(Recorded, "permission", { get: () => Real.permission });
    window.Notification = Recorded;
    Object.assign(window, {
      agentBridgeShown: shown,
      agentBridgeView(value: boolean) {
        inView = value;
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event(value ? "focus" : "blur"));
      },
    });
  });
  async function open() {
    const page = watch(await shared.newPage());
    await page.goto(state().url);
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
    return page;
  }
  const view = (page: Page, inView: boolean) =>
    page.evaluate(
      (value) => (window as unknown as { agentBridgeView: (v: boolean) => void }).agentBridgeView(value),
      inView,
    );
  const desktop = (page: Page) =>
    page.evaluate(() => (window as unknown as { agentBridgeShown: string[] }).agentBridgeShown);
  const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
  const failing = `tabs-${browserName}`;
  await api(token, "POST", "/api/v1/agents", {
    id: failing,
    name: "Failing fixture",
    command: state().fixture,
    args: ["exit", "0"],
    env: {},
  });
  const sessions: Session[] = [];
  async function exitWith(code: number): Promise<string> {
    await api(token, "PUT", `/api/v1/agents/${failing}`, {
      name: "Failing fixture",
      command: state().fixture,
      args: ["exit", String(code)],
      env: {},
    });
    sessions.push(
      await api<Session>(token, "POST", "/api/v1/sessions", {
        project_id: project.id,
        profile_id: failing,
        name: `tabs check ${code}`,
        cols: 80,
        rows: 24,
      }),
    );
    return `Process exited with code ${code}`;
  }
  await api(token, "PATCH", "/api/v1/preferences", { supervision: { desktop_notifications: true } });
  const leader = await open();
  const follower = await open();

  await test.step("a hidden tab shows nothing on the desktop while another tab is in view", async () => {
    await view(leader, false);
    await view(follower, true);
    await follower.waitForTimeout(500);
    const body = await exitWith(11);
    await expect(toast(follower, body)).toBeVisible();
    await follower.waitForTimeout(1_000);
    expect(await desktop(leader)).not.toContain(body);
    expect(await desktop(follower)).not.toContain(body);
    await expect(toast(leader, body)).toHaveCount(0);
  });

  await test.step("with every tab out of view, one tab shows it once", async () => {
    await view(follower, false);
    await leader.waitForTimeout(500);
    const body = await exitWith(12);
    await expect.poll(async () => (await desktop(leader)).filter((text) => text === body).length).toBe(1);
    await leader.waitForTimeout(1_000);
    expect((await desktop(leader)).filter((text) => text === body)).toHaveLength(1);
    expect(await desktop(follower)).not.toContain(body);
  });

  await test.step("when that tab closes, another one takes over", async () => {
    await leader.close();
    await follower.waitForTimeout(500);
    const body = await exitWith(13);
    await expect.poll(async () => (await desktop(follower)).filter((text) => text === body).length).toBe(1);
  });

  for (const session of sessions) {
    await api(token, "DELETE", `/api/v1/sessions/${session.id}`).catch(() => undefined);
  }
  await api(token, "DELETE", `/api/v1/agents/${failing}`).catch(() => undefined);
  await api(token, "PATCH", "/api/v1/preferences", { supervision: { desktop_notifications: false } });
  await shared.close();
  await real.close();
});

test("the supervision pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
