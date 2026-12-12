import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, type Locator, type Page, expect, test } from "@playwright/test";

import { api, git, processAlive, signInLink, state } from "./env";
import { browserToken, screenText, waitForScreen } from "./terminal";
import { errorReport } from "./report";

test.describe.configure({ mode: "serial" });

interface Project {
  id: string;
  name: string;
  path: string;
}

interface Session {
  id: string;
  name: string;
  status: string;
  cwd: string;
  worktree_id: string | null;
  process_id: number | null;
  live: { clients: number } | null;
}

interface Worktree {
  id: string;
  name: string;
  path: string;
  branch: string | null;
  main: boolean;
  origin: string;
}

interface History {
  commits: { subject: string }[];
}

const windows = process.platform === "win32";
const SHELL = windows
  ? {
      command: "powershell",
      args: ["-NoLogo", "-NoProfile", "-NoExit", "-Command", "function prompt { 'PS> ' }"],
      prompt: /^PS>/m,
      write: (file: string, text: string) => `Set-Content -Encoding ascii -Path ${file} -Value '${text}'`,
      append: (file: string, text: string) => `Add-Content -Encoding ascii -Path ${file} -Value '${text}'`,
      location: "(Get-Location).Path; git branch --show-current",
    }
  : {
      command: "sh",
      args: [] as string[],
      prompt: /^\S*[$#]( |$)/m,
      write: (file: string, text: string) => `echo '${text}' > ${file}`,
      append: (file: string, text: string) => `echo '${text}' >> ${file}`,
      location: "pwd -P; git branch --show-current",
    };
const IDENTITY = {
  GIT_AUTHOR_NAME: "Agent Bridge Tests",
  GIT_AUTHOR_EMAIL: "tests@agent-bridge.invalid",
  GIT_COMMITTER_NAME: "Agent Bridge Tests",
  GIT_COMMITTER_EMAIL: "tests@agent-bridge.invalid",
  GIT_TERMINAL_PROMPT: "0",
};
const NAMES = ["main", "api", "ui"] as const;
type Name = (typeof NAMES)[number];
const BRANCHES: Record<Name, string> = { main: "main", api: "feature/api", ui: "feature/ui" };

let context: BrowserContext;
let page: Page;
let token = "";
let profile = "";
let project: Project;
let repo = "";
let repositoryId = "";
const worktrees = {} as Record<Name, Worktree>;
const sessions = {} as Record<Name, Session>;
const pageErrors: string[] = [];

function watch(target: Page): Page {
  target.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  return target;
}

function normalized(path: string): string {
  const slashes = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return windows ? slashes.toLowerCase() : slashes;
}

function sidebar(target: Page): Locator {
  return target.getByRole("complementary", { name: "Projects" });
}

function projectItem(target: Page): Locator {
  return sidebar(target).locator(`[data-testid="project-item"][data-project="${project.id}"]`);
}

function worktreeRow(target: Page, key: string): Locator {
  return projectItem(target).locator(`[data-testid="worktree-item"][data-worktree="${key}"]`);
}

function panel(target: Page): Locator {
  return target.getByTestId("git-panel");
}

function terminalOf(target: Page, name: Name): Locator {
  return target.locator(`[data-testid="terminal"][data-session="${sessions[name].id}"]`);
}

function label(name: Name): string {
  return name === "main" ? "Main workspace" : worktrees[name].name;
}

async function listWorktrees(): Promise<Worktree[]> {
  const list = await api<{ repository: { id: string } | null; worktrees: Worktree[] }>(
    token,
    "GET",
    `/api/v1/projects/${project.id}/worktrees`,
  );
  repositoryId = list.repository?.id ?? repositoryId;
  return list.worktrees;
}

async function current(name: Name): Promise<Session> {
  return api<Session>(token, "GET", `/api/v1/sessions/${sessions[name].id}`);
}

async function lastSubject(name: Name): Promise<string> {
  const history = await api<History>(token, "GET", `/api/v1/worktrees/${worktrees[name].id}/history?limit=1`);
  return history.commits[0]?.subject ?? "";
}

async function grouping(target: Page): Promise<Record<string, string[]>> {
  const rows = await projectItem(target)
    .locator('[data-testid="worktree-item"], [data-testid="session-item"]')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        group: (element as HTMLElement).dataset.testid === "worktree-item",
        key: (element as HTMLElement).dataset.worktree ?? "",
        text: element.textContent ?? "",
      })),
    );
  const groups: Record<string, string[]> = {};
  let key = "";
  for (const row of rows) {
    if (row.group) {
      key = row.key;
      groups[key] = [];
    } else {
      const name = NAMES.find((candidate) => row.text.includes(`git ${candidate}`));
      groups[key]?.push(name ? `git ${name}` : row.text);
    }
  }
  return groups;
}

async function run(name: Name, command: string) {
  await sidebar(page)
    .getByTestId("session-item")
    .filter({ hasText: `git ${name}` })
    .click();
  const terminal = terminalOf(page, name);
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await terminal.click();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
}

async function prompts(name: Name): Promise<number> {
  const screen = await screenText(token, sessions[name].id);
  return screen.split("\n").filter((line) => SHELL.prompt.test(line)).length;
}

async function runAndWait(name: Name, command: string) {
  const before = await prompts(name);
  await run(name, command);
  await expect.poll(() => prompts(name), { timeout: 30_000 }).toBeGreaterThan(before);
}

async function chooseWorktree(name: Name) {
  await panel(page).getByLabel("Working tree shown in the Git panel").selectOption(`w:${worktrees[name].id}`);
  await expect(panel(page)).toHaveAttribute("data-worktree", worktrees[name].id);
  await expect(panel(page).getByTestId("git-panel-context")).toContainText(BRANCHES[name]);
}

async function showTab(name: "Changes" | "Branches" | "History" | "Worktrees") {
  await panel(page).getByRole("tab", { name }).click();
  await expect(panel(page).getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
}

async function openCommandFromPalette(title: string) {
  await page.keyboard.press("ControlOrMeta+Shift+P");
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill(title);
  await expect(palette.getByRole("option").first()).toContainText(title);
  await palette.getByRole("combobox").press("Enter");
}

async function createWorktreeFromBranch(dialog: Locator, branch: string): Promise<Worktree> {
  await dialog.getByLabel("Existing branch").check();
  await dialog.getByLabel("Branch", { exact: true }).selectOption(branch);
  await expect(dialog.getByTestId("planned-path")).toContainText(branch.replace("/", "-"));
  await dialog.getByRole("button", { name: "Create working tree" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect.poll(async () => (await listWorktrees()).some((item) => item.branch === branch)).toBe(true);
  const created = (await listWorktrees()).find((item) => item.branch === branch);
  if (!created) throw new Error(`no working tree for ${branch}`);
  return created;
}

async function startSession(name: Name, opener: () => Promise<void>) {
  await opener();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog.getByLabel("Working tree")).toHaveValue(worktrees[name].id);
  await dialog.getByText("Git shell").click();
  await dialog.getByLabel("Session name (optional)").fill(`git ${name}`);
  await dialog.getByRole("button", { name: "Start session" }).click();
  await expect(dialog).toBeHidden();
  const view = page.getByTestId("terminal");
  await expect(view).toHaveAttribute("data-phase", "live");
  const id = (await view.getAttribute("data-session")) ?? "";
  sessions[name] = await api<Session>(token, "GET", `/api/v1/sessions/${id}`);
  await expect.poll(() => prompts(name), { timeout: 30_000 }).toBeGreaterThan(0);
}

async function expectProcessesUnchanged() {
  for (const name of NAMES) {
    const now = await current(name);
    expect(now.status, name).toBe("running");
    expect(now.process_id, name).toBe(sessions[name].process_id);
    expect(processAlive(now.process_id ?? 0), name).toBe(true);
  }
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

async function openRemoval(name: Name): Promise<Locator> {
  await worktreeRow(page, worktrees[name].id)
    .getByRole("button", { name: `${label(name)} actions` })
    .click();
  await page.getByRole("menuitem", { name: /^Remove/ }).click();
  const dialog = page.getByRole("dialog", { name: "Remove working tree" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = watch(await context.newPage());
  await page.goto(signInLink());
  await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  token = await browserToken(page);
  repo = join(state().home, `git-${browserName}`);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "--quiet"]);
  writeFileSync(join(repo, "README.md"), `# git ${browserName}\n`);
  writeFileSync(join(repo, ".gitattributes"), "* -text\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "--quiet", "-m", "Initial commit"]);
  profile = `git-shell-${browserName}`;
  await api(token, "POST", "/api/v1/agents", {
    id: profile,
    name: "Git shell",
    command: SHELL.command,
    args: SHELL.args,
    env: IDENTITY,
  });
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  await api(token, "DELETE", `/api/v1/agents/${profile}`).catch(() => undefined);
  const latest = await api<Record<string, unknown>>(token, "GET", "/api/v1/workspace");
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
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("steps 1-23: worktrees, sessions, status, diffs, history, compare, reopening and safe removal", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  let storage: Awaited<ReturnType<BrowserContext["storageState"]>>;

  await test.step("1. import a repository", async () => {
    await page.getByRole("button", { name: "Import repository" }).click();
    const dialog = page.getByRole("dialog", { name: "Import a local repository" });
    const pathInput = dialog.getByLabel("Folder path");
    await expect(pathInput).not.toHaveValue("");
    await pathInput.fill(repo);
    await pathInput.press("Enter");
    await expect(dialog.getByText(repo, { exact: false }).first()).toBeVisible();
    await dialog.getByRole("button", { name: "Import this folder" }).click();
    await expect(dialog).toBeHidden();
    const projects = await api<Project[]>(token, "GET", "/api/v1/projects");
    const imported = projects.find((candidate) => normalized(candidate.path) === normalized(repo));
    if (!imported) throw new Error("the repository was not imported");
    project = imported;
    await expect(projectItem(page)).toBeVisible();
    const [main] = await listWorktrees();
    if (!main) throw new Error("the main working tree is not listed");
    worktrees.main = main;
    expect(main).toMatchObject({ main: true, origin: "imported", branch: "main" });
    await expect(projectItem(page).getByTestId("worktree-item")).toHaveCount(0);
  });

  await test.step("2. create the branch feature/api", async () => {
    await page.getByRole("button", { name: /Show the Git panel/ }).click();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByTestId("git-panel-context")).toContainText("Main workspace");
    await showTab("Branches");
    await panel(page).getByRole("button", { name: "Create branch" }).click();
    const dialog = page.getByRole("dialog", { name: "Create branch" });
    await dialog.getByLabel("Branch name").fill("feature/api");
    await expect(dialog.getByLabel("Start from")).toHaveValue("main");
    await dialog.getByRole("button", { name: "Create branch" }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page).getByRole("list", { name: "Local branches" })).toContainText("feature/api");
  });

  await test.step("3. create its working tree", async () => {
    await projectItem(page)
      .getByRole("button", { name: `${project.name} actions` })
      .click();
    await page.getByRole("menuitem", { name: "New working tree…" }).click();
    const dialog = page.getByRole("dialog", { name: "New working tree" });
    worktrees.api = await createWorktreeFromBranch(dialog, "feature/api");
    expect(worktrees.api.origin).toBe("managed");
    expect(existsSync(worktrees.api.path)).toBe(true);
    await expect(worktreeRow(page, worktrees.api.id)).toContainText("feature/api");
    await expect(worktreeRow(page, worktrees.main.id)).toContainText("Main workspace");
  });

  await test.step("4. create the branch feature/ui", async () => {
    await openCommandFromPalette("Create branch");
    const dialog = page.getByRole("dialog", { name: "Create branch" });
    await dialog.getByLabel("Branch name").fill("feature/ui");
    await dialog.getByRole("button", { name: "Create branch" }).click();
    await expect(dialog).toBeHidden();
    await expect(panel(page).getByRole("list", { name: "Local branches" })).toContainText("feature/ui");
  });

  await test.step("5. create its working tree", async () => {
    await openCommandFromPalette("Create worktree");
    const dialog = page.getByRole("dialog", { name: "New working tree" });
    worktrees.ui = await createWorktreeFromBranch(dialog, "feature/ui");
    await expect(worktreeRow(page, worktrees.ui.id)).toContainText("feature/ui");
    await expect(projectItem(page).getByTestId("worktree-item")).toHaveCount(3);
  });

  await test.step("6. start three sessions, one in each working tree", async () => {
    await panel(page).getByRole("button", { name: "Close the Git panel" }).click();
    await startSession("main", async () => {
      await page.getByRole("button", { name: `New session in ${project.name}` }).click();
      await page
        .getByRole("dialog", { name: "New session" })
        .getByLabel("Working tree")
        .selectOption(worktrees.main.id);
    });
    for (const name of ["api", "ui"] as const) {
      await startSession(name, () =>
        worktreeRow(page, worktrees[name].id)
          .getByRole("button", { name: `New session in ${label(name)}` })
          .click(),
      );
    }
    for (const name of NAMES) {
      expect(sessions[name].worktree_id, name).toBe(worktrees[name].id);
      expect(normalized(sessions[name].cwd), name).toBe(normalized(worktrees[name].path));
    }
  });

  await test.step("7. change files independently in each terminal", async () => {
    await runAndWait("main", SHELL.write("notes.txt", "main notes"));
    await runAndWait("api", SHELL.write("api.txt", "api endpoint"));
    await runAndWait("ui", SHELL.append("README.md", "ui heading"));
    await runAndWait("ui", SHELL.write("ui.txt", "ui screen"));
  });

  await test.step("8. every shell runs in its own working tree", async () => {
    for (const name of NAMES) {
      await runAndWait(name, SHELL.location);
      const screen = await waitForScreen(token, sessions[name].id, (text) =>
        normalized(text.replaceAll("\n", "")).includes(normalized(worktrees[name].path)),
      );
      expect(screen.split("\n").map((line) => line.trim())).toContain(BRANCHES[name]);
    }
  });

  await test.step("9. the Git panel shows the status of the chosen working tree only", async () => {
    await page.getByRole("button", { name: /Show the Git panel/ }).click();
    await showTab("Changes");
    const changes = panel(page).getByTestId("changes-view");
    await chooseWorktree("ui");
    await expect(changes.getByRole("region", { name: "Unstaged" })).toContainText("README.md");
    await expect(changes.getByRole("region", { name: "Untracked" })).toContainText("ui.txt");
    await expect(changes).not.toContainText("api.txt");
    await expect(changes).not.toContainText("notes.txt");
    await chooseWorktree("api");
    await expect(changes.getByRole("region", { name: "Untracked" })).toContainText("api.txt");
    await expect(changes).not.toContainText("README.md");
    await chooseWorktree("main");
    await expect(changes.getByRole("region", { name: "Untracked" })).toContainText("notes.txt");
    await expect(changes).not.toContainText("ui.txt");
    await expectAccessible(page, '[data-testid="git-panel"]');
  });

  await test.step("10. diffs of a modified and an untracked file", async () => {
    await chooseWorktree("ui");
    const changes = panel(page).getByTestId("changes-view");
    await changes
      .getByRole("region", { name: "Unstaged" })
      .getByRole("button", { name: /README\.md/ })
      .click();
    const detail = panel(page).getByTestId("diff-detail");
    await expect(detail.getByTestId("diff-viewer")).toContainText("ui heading");
    await expect(detail.getByTestId("diff-viewer")).toContainText("# git");
    await detail.getByRole("button", { name: "Back" }).click();
    await changes
      .getByRole("region", { name: "Untracked" })
      .getByRole("button", { name: /ui\.txt/ })
      .click();
    await expect(panel(page).getByTestId("diff-detail").getByTestId("diff-viewer")).toContainText(
      "ui screen",
    );
    await panel(page).getByTestId("diff-detail").getByRole("button", { name: "Back" }).click();
  });

  await test.step("11. commit from the terminals", async () => {
    await runAndWait("api", "git add -A; git commit -q -m 'Add API endpoint'");
    await runAndWait("ui", "git add -A; git commit -q -m 'Add UI screen'");
    await expect.poll(() => lastSubject("api"), { timeout: 30_000 }).toBe("Add API endpoint");
    await expect.poll(() => lastSubject("ui"), { timeout: 30_000 }).toBe("Add UI screen");
    await expect.poll(() => lastSubject("main")).toBe("Initial commit");
    await chooseWorktree("ui");
    await expect(panel(page).getByText("The working tree is clean.")).toBeVisible({ timeout: 30_000 });
  });

  await test.step("12. the history of each working tree", async () => {
    await showTab("History");
    const commits = panel(page).getByRole("list", { name: "Commits" });
    await expect(commits.getByRole("button").first()).toContainText("Add UI screen");
    await expect(commits.getByRole("button").first()).toContainText("HEAD");
    await expect(commits).toContainText("Initial commit");
    await expect(commits).not.toContainText("Add API endpoint");
    await commits.getByRole("button", { name: /Add UI screen/ }).click();
    const detail = panel(page).getByTestId("commit-detail");
    await expect(detail.getByRole("list", { name: "Changed files" })).toContainText("README.md");
    await expect(detail.getByRole("list", { name: "Changed files" })).toContainText("ui.txt");
    await detail.getByRole("button", { name: "Back" }).click();
    await chooseWorktree("api");
    await expect(commits.getByRole("button").first()).toContainText("Add API endpoint");
    await expect(commits).not.toContainText("Add UI screen");
    await expectAccessible(page, '[data-testid="git-panel"]');
  });

  await test.step("13. compare branches from their common ancestor", async () => {
    await showTab("Branches");
    const form = panel(page).getByRole("form", { name: "Compare branches" });
    await expect(form.getByLabel("Base reference")).toHaveValue("main");
    await expect(form.getByLabel("Compared reference")).toHaveValue("feature/api");
    await form.getByRole("button", { name: /Compare$/ }).click();
    const detail = panel(page).getByTestId("compare-detail");
    await expect(detail.getByTestId("compare-summary")).toContainText(
      "1 commit ahead, 0 commits behind main",
    );
    await expect(detail.getByRole("region", { name: "Only on feature/api" })).toContainText(
      "Add API endpoint",
    );
    await expect(detail.getByRole("list", { name: "Changed files" })).toContainText("api.txt");
    await expect(detail).toContainText("This is not a merge preview.");
    await detail.getByRole("button", { name: "Back" }).click();
  });

  await test.step("14. close the browser", async () => {
    storage = await context.storageState();
    await context.close();
    for (const name of NAMES) await expect.poll(async () => (await current(name)).live?.clients).toBe(0);
    await expectProcessesUnchanged();
  });

  await test.step("15. reopen the workspace", async () => {
    context = await browser.newContext({ storageState: storage, viewport: { width: 1440, height: 900 } });
    page = watch(await context.newPage());
    await page.goto(state().url);
    await expect(projectItem(page)).toBeVisible();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole("tab", { name: "Branches" })).toHaveAttribute("aria-selected", "true");
  });

  await test.step("16. the same processes are still running", async () => {
    await expectProcessesUnchanged();
    for (const name of NAMES) {
      await runAndWait(name, "git branch --show-current");
      await waitForScreen(token, sessions[name].id, (text) =>
        text.split("\n").some((line) => line.trim() === BRANCHES[name]),
      );
    }
    await expectProcessesUnchanged();
  });

  await test.step("17. sessions are still attached to their working trees", async () => {
    for (const name of NAMES) {
      const now = await current(name);
      expect(now.worktree_id, name).toBe(worktrees[name].id);
      expect(normalized(now.cwd), name).toBe(normalized(worktrees[name].path));
    }
    await expect(projectItem(page).getByTestId("worktree-item")).toHaveCount(3);
    await expect
      .poll(() => grouping(page))
      .toEqual({
        [worktrees.main.id]: ["git main"],
        [worktrees.api.id]: ["git api"],
        [worktrees.ui.id]: ["git ui"],
      });
  });

  await test.step("18-19. removing a working tree with a running session is refused", async () => {
    await runAndWait("api", SHELL.write("draft.txt", "draft"));
    const dialog = await openRemoval("api");
    const blockers = dialog.getByTestId("removal-blockers");
    await expect(blockers.locator('[data-code="active_sessions"]')).toBeVisible();
    await expect(blockers.locator('[data-code="untracked_files"]')).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Remove folder" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    const removal = await api<{ path: string; head: string; allowed: boolean }>(
      token,
      "GET",
      `/api/v1/worktrees/${worktrees.api.id}/removal`,
    );
    expect(removal.allowed).toBe(false);
    const forced = await fetch(
      `http://127.0.0.1:${state().port}/api/v1/worktrees/${worktrees.api.id}/remove`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ path: removal.path, head: removal.head }),
      },
    );
    const operation = (await forced.json()) as { id: string; state: string; error_code: string | null };
    await expect
      .poll(
        async () =>
          (await api<typeof operation>(token, "GET", `/api/v1/git/operations/${operation.id}`)).state,
      )
      .toBe("failed");
    expect(
      (await api<typeof operation>(token, "GET", `/api/v1/git/operations/${operation.id}`)).error_code,
    ).toBe("active_sessions");
    expect(existsSync(worktrees.api.path)).toBe(true);
    expect((await listWorktrees()).map((item) => item.id)).toContain(worktrees.api.id);
    expect((await current("api")).status).toBe("running");
  });

  await test.step("20. stop its session explicitly", async () => {
    await projectItem(page).getByRole("button", { name: "git api actions" }).click();
    await page.getByRole("menuitem", { name: "Stop", exact: true }).click();
    const preferences = await api<{ confirm_before_stop: boolean }>(token, "GET", "/api/v1/preferences");
    if (preferences.confirm_before_stop) {
      const confirm = page.getByRole("dialog", { name: "Stop git api?" });
      await confirm.getByRole("button", { name: "Stop session" }).click();
      await expect(confirm).toBeHidden();
    }
    await expect
      .poll(async () => (await current("api")).status, { timeout: 30_000 })
      .toMatch(/^(exited|failed|interrupted)$/);
    expect(processAlive(sessions.api.process_id ?? 0)).toBe(false);
  });

  await test.step("21. uncommitted files still block the removal", async () => {
    const dialog = await openRemoval("api");
    const blockers = dialog.getByTestId("removal-blockers");
    await expect(blockers.locator('[data-code="untracked_files"]')).toBeVisible();
    await expect(blockers.locator('[data-code="active_sessions"]')).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Remove folder" })).toBeDisabled();
    rmSync(join(worktrees.api.path, "draft.txt"));
    await dialog.getByRole("button", { name: "Check again" }).click();
    await expect(dialog.getByTestId("removal-blockers")).toHaveCount(0);
    await expect(dialog.getByText("The branch feature/api is kept.", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Remove folder" })).toBeDisabled();
  });

  await test.step("22. remove the clean working tree", async () => {
    const dialog = page.getByRole("dialog", { name: "Remove working tree" });
    await dialog.getByLabel("Delete this folder").check();
    await dialog.getByRole("button", { name: "Remove folder" }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    expect(existsSync(worktrees.api.path)).toBe(false);
    await expect
      .poll(async () => (await listWorktrees()).map((item) => item.id))
      .not.toContain(worktrees.api.id);
    await expect(worktreeRow(page, worktrees.api.id)).toHaveCount(0);
    await expect(worktreeRow(page, "removed")).toBeVisible();
    await expect.poll(() => grouping(page)).toMatchObject({ removed: ["git api"] });
  });

  await test.step("23. its branch and history are kept", async () => {
    const branches = await api<{ references: { short: string; worktree_id: string | null }[] }>(
      token,
      "GET",
      `/api/v1/repositories/${repositoryId}/branches`,
    );
    expect(
      branches.references.find((reference) => reference.short === "feature/api")?.worktree_id,
    ).toBeNull();
    expect(branches.references.map((reference) => reference.short)).toContain("feature/api");
    const log = execFileSync("git", ["log", "--format=%s", "feature/api"], { cwd: repo, encoding: "utf8" });
    expect(log.trim().split("\n")).toEqual(["Add API endpoint", "Initial commit"]);
    await expect(page.getByRole("button", { name: /Hide the Git panel/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await chooseWorktree("main");
    await showTab("Branches");
    await expect(panel(page).getByRole("list", { name: "Local branches" })).toContainText("feature/api");
    for (const name of ["main", "ui"] as const) expect((await current(name)).status, name).toBe("running");
    expect(pageErrors).toEqual([]);
  });
});
