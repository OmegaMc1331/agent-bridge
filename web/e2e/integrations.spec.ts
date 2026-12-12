import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, type Locator, type Page, expect, test } from "@playwright/test";

import { api, git, root, signInLink, state } from "./env";
import { browserToken } from "./terminal";
import { errorReport } from "./report";

test.describe.configure({ mode: "serial" });

const EXAMPLE = join(root, "examples", "custom-adapter");

let context: BrowserContext;
let page: Page;
let token = "";
let projectId = "";
let profileId = "";
let importedId = "";
const pageErrors: string[] = [];

async function expectAccessible(target: Page, include: string) {
  const results = await new AxeBuilder({ page: target }).include(include).analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} (${node.failureSummary ?? ""})`).join("; ")}`,
    ),
  ).toEqual([]);
}

async function openSettings(section: string) {
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: section })
    .click();
  return settings;
}

// Safari, and WebKit on macOS, move Tab only between text fields unless the person
// asks for every control, which Option+Tab does without changing a setting.
function key(name: "Tab" | "Shift+Tab"): string {
  const webkit = page.context().browser()?.browserType().name() === "webkit";
  return webkit && process.platform === "darwin" ? `Alt+${name}` : name;
}

// Presses Tab until the element has the focus, as someone using the keyboard
// would; fails if it is not in the tab order within the limit.
async function tabTo(target: Locator, limit = 80) {
  const visited: string[] = [];
  for (let presses = 0; presses <= limit; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    visited.push(
      await page.evaluate(() => {
        const element = document.activeElement;
        if (!element) return "nothing";
        const name = element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 30) ?? "";
        const where = element.closest("dialog")?.querySelector("h2")?.textContent ?? "page";
        return `${element.tagName.toLowerCase()} "${name}" in ${where}`;
      }),
    );
    if (presses < limit) await page.keyboard.press(key("Tab"));
  }
  const path = [...new Set(visited)].join(" > ");
  throw new Error(`Tab never reached ${target.toString()}; the focus went through ${path}`);
}

async function integrationApi(secret: string, path: string): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${state().port}/api/integrations/v1${path}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  return response.status;
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  await page.goto(signInLink());
  await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
  token = await browserToken(page);
  const repo = join(state().home, `integrations-${browserName}`);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "--quiet"]);
  writeFileSync(join(repo, "README.md"), `# integrations ${browserName}\n`);
  git(repo, ["add", "."]);
  git(repo, ["commit", "--quiet", "-m", "Initial commit"]);
  projectId = (await api<{ id: string }>(token, "POST", "/api/v1/projects", { path: repo })).id;
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (projectId) {
    await api(token, "DELETE", `/api/v1/projects/${projectId}?stop_sessions=true`).catch(() => undefined);
  }
  for (const id of [profileId, importedId]) {
    if (id) await api(token, "DELETE", `/api/v1/agents/${id}`).catch(() => undefined);
  }
  await api(token, "POST", "/api/v1/integrations/example-agent/disable").catch(() => undefined);
  await api(token, "DELETE", "/api/v1/integrations/example-agent").catch(() => undefined);
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("integrations, tokens, reported agent state and portable profiles from the interface", async ({
  browserName,
}) => {
  test.setTimeout(240_000);

  await test.step("register the example adapter from its manifest and turn it on", async () => {
    const settings = await openSettings("Integrations");
    await expect(settings.getByTestId("integration-row").first()).toBeVisible();
    await settings.getByLabel("Manifest file").setInputFiles(join(EXAMPLE, "manifest.json"));
    const row = settings.getByTestId("integration-row").filter({ hasText: "Example agent adapter" });
    await expect(row.getByText("Off")).toBeVisible();
    const details = settings.getByTestId("integration-details");
    await expect(details.getByText("approval_requested")).toBeVisible();
    await expectAccessible(page, '[data-testid="integrations-settings"]');
    await details.getByRole("button", { name: "Turn on…" }).click();
    const confirm = page.getByRole("dialog", { name: "Turn on Example agent adapter?" });
    await expectAccessible(page, "dialog[open]:last-of-type");
    await confirm.getByRole("button", { name: "Turn on" }).click();
    await expect(row.getByText("On", { exact: true })).toBeVisible();
  });

  let secret = "";
  await test.step("create a token, shown once, that reads only what it was given", async () => {
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "API tokens" })
      .click();
    await settings.getByRole("button", { name: "Create token" }).click();
    const create = page.getByRole("dialog", { name: "Create an integration token" });
    await create.getByRole("textbox", { name: "Name" }).fill(`Dashboard ${browserName}`);
    await expectAccessible(page, "dialog[open]:last-of-type");
    await create.getByRole("button", { name: "Create token" }).click();
    const shown = page.getByRole("dialog", { name: "Copy your token now" });
    secret = await shown.getByRole("textbox", { name: "Token" }).inputValue();
    expect(secret).toMatch(/^abt_[0-9a-f]{16}_[0-9a-f]{64}$/);
    await shown.getByRole("button", { name: "Done" }).click();
    expect(await page.content()).not.toContain(secret);
    expect(await integrationApi(secret, "/sessions")).toBe(200);
    expect(await integrationApi(secret, "/projects")).toBe(403);
    await expectAccessible(page, '[data-testid="tokens-settings"]');
  });

  await test.step("give a profile the adapter from the profile editor", async () => {
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Agents" })
      .click();
    await settings.getByRole("button", { name: "Add agent" }).click();
    const editor = page.getByRole("dialog", { name: "Add an agent" });
    await editor.getByRole("textbox", { name: "Name" }).fill(`Example ${browserName}`);
    await editor.getByRole("textbox", { name: "Command" }).fill(process.execPath);
    await editor.getByRole("textbox", { name: "Arguments" }).fill(`${join(EXAMPLE, "agent.mjs")}\n--auto`);
    await editor.getByRole("combobox", { name: "Adapter" }).selectOption({ label: "Example agent adapter" });
    await expectAccessible(page, "dialog[open]:last-of-type");
    await editor.getByRole("button", { name: "Add agent" }).click();
    const row = settings.getByTestId("agent-row").filter({ hasText: `Example ${browserName}` });
    await expect(row.getByText("Example agent adapter")).toBeVisible();
    const profiles = await api<{ id: string; name: string; adapter: string | null }[]>(
      token,
      "GET",
      "/api/v1/agents",
    );
    const created = profiles.find((item) => item.name === `Example ${browserName}`);
    expect(created?.adapter).toBe("example-agent");
    profileId = created?.id ?? "";
  });

  await test.step("export the profile without secrets, import it back unreviewed, then review it", async () => {
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: `Export Example ${browserName}` }).click();
    const exported = page.getByRole("dialog", { name: `Export Example ${browserName}` });
    await expect(exported.getByLabel("File contents")).toContainText('"adapter": "example-agent"');
    await expect(exported.getByLabel("File contents")).toContainText('"args": []');
    await exported.getByRole("radio", { name: /Custom/ }).click();
    await exported.getByRole("checkbox", { name: "--auto" }).check();
    await expect(exported.getByLabel("File contents")).toContainText('"--auto"');
    await expect(exported.getByRole("button", { name: "Save file" })).toBeDisabled();
    await exported.getByRole("checkbox", { name: /I checked the file above/ }).check();
    await expectAccessible(page, "dialog[open]:last-of-type");
    const shown = await exported.getByLabel("File contents").textContent();
    const download = page.waitForEvent("download");
    await exported.getByRole("button", { name: "Save file" }).click();
    const file = join(state().home, `exported-${browserName}.json`);
    await (await download).saveAs(file);
    const saved = readFileSync(file, "utf8");
    expect(saved).toBe(shown);
    expect(JSON.parse(saved).format_version).toBe(1);
    expect(JSON.parse(saved).args).toEqual(["--auto"]);

    await settings.getByRole("button", { name: "Import" }).click();
    const importing = page.getByRole("dialog", { name: "Import an agent profile" });
    await importing.getByLabel("Profile file").setInputFiles(file);
    await expect(importing.getByTestId("import-preview")).toContainText(`Example ${browserName}`);
    await expectAccessible(page, "dialog[open]:last-of-type");
    await importing.getByRole("button", { name: "Import" }).click();
    const unreviewed = settings
      .getByTestId("agent-row")
      .filter({ has: page.getByRole("img", { name: "Not reviewed" }) });
    await expect(unreviewed).toHaveCount(1);
    const profiles = await api<{ id: string; verified: boolean }[]>(token, "GET", "/api/v1/agents");
    importedId = profiles.find((item) => !item.verified)?.id ?? "";
    expect(importedId).not.toBe("");
    await unreviewed.getByRole("button", { name: "Review" }).click();
    const review = page.getByRole("dialog", { name: /^Review / });
    await review.getByRole("button", { name: "Allow this profile" }).click();
    await expect(unreviewed).toHaveCount(0);
    await settings.getByRole("button", { name: "Done" }).click();
    await expect(settings).toBeHidden();
  });

  await test.step("the supervision view shows what the agent reports, as reported", async () => {
    const session = await api<{ id: string }>(token, "POST", "/api/v1/sessions", {
      project_id: projectId,
      profile_id: profileId,
      name: `Reported ${browserName}`,
      cols: 100,
      rows: 30,
    });
    await page.getByRole("radiogroup", { name: "View" }).getByRole("radio", { name: "Supervision" }).click();
    const row = page.getByTestId("supervision-row").filter({ hasText: `Reported ${browserName}` });
    const cell = row.getByTestId("agent-state");
    await expect(cell).toContainText("Waiting for input", { timeout: 30_000 });
    await expect(cell).toContainText("via Example agent adapter");
    await expect(cell).toHaveAttribute("title", /Reported by the Example agent adapter/);
    await expect(page.getByRole("button", { name: /approve/i })).toHaveCount(0);
    await expectAccessible(page, "main");
    await api(token, "POST", `/api/v1/sessions/${session.id}/stop`);
  });

  await test.step("a revoked token loses access at once", async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "API tokens" })
      .click();
    await settings
      .getByTestId("token-row")
      .filter({ hasText: `Dashboard ${browserName}` })
      .getByRole("button", { name: "Revoke" })
      .click();
    await page
      .getByRole("dialog", { name: `Revoke Dashboard ${browserName}?` })
      .getByRole("button", { name: "Revoke" })
      .click();
    await expect(
      settings.getByTestId("token-row").filter({ hasText: `Dashboard ${browserName}` }),
    ).toContainText("Revoked");
    expect(await integrationApi(secret, "/sessions")).toBe(401);
    await settings.getByRole("button", { name: "Done" }).click();
    await expect(settings).toBeHidden();
  });

  await test.step("integrations, tokens and profile import work from the keyboard alone", async () => {
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await expect(page.getByRole("combobox", { name: "Type a command or a session name" })).toBeFocused();
    await page.keyboard.type("Open settings");
    await page.keyboard.press("Enter");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    const sections = settings.getByRole("navigation", { name: "Settings sections" });

    // Open an adapter, ask to turn it on, and step back with Escape.
    await tabTo(sections.getByRole("button", { name: "Integrations" }));
    await page.keyboard.press("Enter");
    const claude = settings
      .getByTestId("integration-row")
      .filter({ hasText: "Claude Code" })
      .getByRole("button")
      .first();
    await tabTo(claude);
    await page.keyboard.press("Enter");
    await expect(claude).toHaveAttribute("aria-expanded", "true");
    await tabTo(settings.getByTestId("integration-details").getByRole("button", { name: "Turn on…" }));
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("dialog", { name: /^Turn on Claude Code/ });
    await expect(confirm).toBeVisible();
    // A confirmation to read opens on its title.
    await expect(confirm.getByRole("heading", { name: /^Turn on Claude Code/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(settings).toBeVisible();
    await expect(claude).toContainText("Off");
    await expect(
      settings.getByTestId("integration-details").getByRole("button", { name: "Turn on…" }),
    ).toBeFocused();

    // Create a token with one more scope, then revoke it.
    await tabTo(sections.getByRole("button", { name: "API tokens" }));
    await page.keyboard.press("Enter");
    await tabTo(settings.getByRole("button", { name: "Create token" }));
    await page.keyboard.press("Enter");
    const create = page.getByRole("dialog", { name: "Create an integration token" });
    // A form opens on its first field.
    await expect(create.getByRole("textbox", { name: "Name" })).toBeFocused();
    await page.keyboard.type(`Keyboard ${browserName}`);
    const projects = create.getByRole("checkbox", { name: /^projects:read/ });
    await tabTo(projects);
    await page.keyboard.press("Space");
    await expect(projects).toBeChecked();
    await tabTo(create.getByRole("button", { name: "Create token" }));
    await page.keyboard.press("Enter");
    const shown = page.getByRole("dialog", { name: "Copy your token now" });
    const typed = await shown.getByRole("textbox", { name: "Token" }).inputValue();
    expect(await integrationApi(typed, "/projects")).toBe(200);
    await tabTo(shown.getByRole("button", { name: "Done" }));
    await page.keyboard.press("Enter");
    await expect(shown).toBeHidden();
    const row = settings.getByTestId("token-row").filter({ hasText: `Keyboard ${browserName}` });
    await tabTo(row.getByRole("button", { name: "Revoke" }));
    await page.keyboard.press("Enter");
    const revoke = page.getByRole("dialog", { name: `Revoke Keyboard ${browserName}?` });
    // A confirmation that cannot be undone opens on its safe choice.
    await expect(revoke.getByRole("button", { name: "Cancel" })).toBeFocused();
    await tabTo(revoke.getByRole("button", { name: "Revoke" }));
    await page.keyboard.press("Enter");
    await expect(row).toContainText("Revoked");
    expect(await integrationApi(typed, "/projects")).toBe(401);

    // Open the profile import and leave it with Escape, then leave the settings.
    await tabTo(sections.getByRole("button", { name: "Agents" }));
    await page.keyboard.press("Enter");
    await tabTo(settings.getByRole("button", { name: "Import" }));
    await page.keyboard.press("Enter");
    const importing = page.getByRole("dialog", { name: "Import an agent profile" });
    await expect(importing).toBeVisible();
    // Nothing to fill in yet: it opens on its title, and Tab stays inside it.
    await expect(importing.getByRole("heading", { name: "Import an agent profile" })).toBeFocused();
    for (const name of ["Shift+Tab", "Tab", "Tab", "Tab", "Tab", "Tab"] as const) {
      await page.keyboard.press(key(name));
      expect(await importing.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(importing).toBeHidden();
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("button", { name: "Import" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  });

  expect(pageErrors).toEqual([]);
});
