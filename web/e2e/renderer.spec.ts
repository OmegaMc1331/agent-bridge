import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken, waitForScreen } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

// How terminals are drawn when WebGL is missing, lost or exhausted (N-12 of the v1.0.0-rc.1 audit). The
// qualification workflow runs it with AGENT_BRIDGE_E2E_RENDERER=1; RENDERER_ROUNDS sets how many times a
// live terminal loses its context.
test.describe.configure({ mode: "serial" });

interface Session {
  id: string;
}
interface Project {
  id: string;
}
type Workspace = Record<string, unknown> & { revision: number };

const PROFILE = "echo-renderer";
const ROUNDS = Number(process.env.RENDERER_ROUNDS ?? "10");
const MANY = 20;
// A round or a terminal takes about 5 seconds on the slowest runner (macOS Apple silicon); each test
// gets 15 seconds for each, so that the configuration's 90 seconds do not cut a run short.
const PER_STEP_MS = 15_000;

let context: BrowserContext;
let page: Page;
let token = "";
let project: Project | null = null;
const pageErrors: string[] = [];
// Console errors a deliberately lost context can bring, counted rather than failing: they come from
// the loss the test causes, not from the interface.
const lossReports: string[] = [];
let losing = false;
const findings: Record<string, unknown> = {};
// WebKit keeps at most 16 WebGL contexts on a page and counts a lost one until it is collected: making
// one more takes back the oldest, with a warning, and with an INVALID_OPERATION when that one was lost
// already (FQ-F18). Both are reported at the call that made the new context, xterm.js's for a new
// terminal. They are counted, and there can be no more of them than contexts made beyond the limit.
const WEBKIT_CONTEXTS = 16;
const TOO_MANY = "There are too many active WebGL contexts on this page, the oldest context will be lost.";
const ALREADY_LOST = "WebGL: INVALID_OPERATION: loseContext: context already lost";
const takenBack = { tooMany: 0, alreadyLost: 0 };
interface Counted {
  webglContextsMade?: number;
}

function terminalOf(session: Session) {
  return page.locator(`[data-testid="terminal"][data-session="${session.id}"]`);
}

function sessionItem(name: string) {
  return page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: name });
}

async function start(name: string): Promise<Session> {
  return api<Session>(token, "POST", "/api/v1/sessions", {
    project_id: project?.id,
    profile_id: PROFILE,
    name,
    cols: 100,
    rows: 30,
  });
}

// A running session is stopped before it is deleted, as the API asks.
async function remove(session: Session) {
  await api(token, "POST", `/api/v1/sessions/${session.id}/stop`);
  await expect
    .poll(
      async () => (await api<{ status: string }>(token, "GET", `/api/v1/sessions/${session.id}`)).status,
      {
        timeout: 15_000,
      },
    )
    .not.toBe("running");
  await api(token, "DELETE", `/api/v1/sessions/${session.id}`);
}

async function open(session: Session, name: string) {
  await sessionItem(name).click();
  const terminal = terminalOf(session);
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await waitForScreen(token, session.id, (text) => text.includes("READY"));
  return terminal;
}

async function typeAndSee(session: Session, text: string) {
  const terminal = terminalOf(session);
  await terminal.click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await waitForScreen(token, session.id, (screen) => screen.includes(`LINE ${text}`));
  if ((await terminal.getAttribute("data-renderer")) === "webgl") {
    // WebGL draws the text into a canvas, which the page cannot read back as text: the canvas is
    // checked to be there and drawn at the terminal's size, and the line to have reached the session.
    await expect
      .poll(() =>
        terminal.evaluate((element) =>
          Array.from(element.querySelectorAll("canvas")).some(
            (canvas) => canvas.width > 0 && canvas.height > 0,
          ),
        ),
      )
      .toBe(true);
    return;
  }
  // What the page itself shows when the DOM draws it.
  await expect
    .poll(() => terminal.evaluate((element) => element.textContent ?? ""), { timeout: 15_000 })
    .toContain(`LINE ${text}`);
}

test.beforeAll(async ({ browser, browserName }) => {
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  // The interface draws with WebGL only on a graphics processor; the hosted runners have none, so the
  // renderer's name is reported as a processor-less one, the same for every browser, for the WebGL path
  // to be taken where the browser gives the page a working context at all.
  await context.addInitScript(() => {
    const made = new WeakSet<object>();
    const counted = window as Counted;
    counted.webglContextsMade = 0;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const result = (
        getContext as (this: HTMLCanvasElement, ...args: unknown[]) => RenderingContext | null
      ).apply(this, args);
      if (result && (args[0] === "webgl2" || args[0] === "webgl") && !made.has(result)) {
        made.add(result);
        counted.webglContextsMade = (counted.webglContextsMade ?? 0) + 1;
      }
      return result;
    } as typeof getContext;
  });
  await context.addInitScript(() => {
    const patch = (prototype: WebGLRenderingContext | WebGL2RenderingContext) => {
      const original = prototype.getParameter;
      prototype.getParameter = function (this: WebGLRenderingContext, name: number) {
        if (name === 0x9246 || name === 0x1f01) return "Qualification graphics processor";
        return original.call(this, name) as unknown;
      };
    };
    if (typeof WebGL2RenderingContext !== "undefined") patch(WebGL2RenderingContext.prototype);
    if (typeof WebGLRenderingContext !== "undefined") patch(WebGLRenderingContext.prototype);
  });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(errorReport(error)));
  page.on("console", (message) => {
    if (message.type() !== "error" || isWebglLostReport(message)) return;
    if (message.text() === TOO_MANY) {
      takenBack.tooMany += 1;
      return;
    }
    if (message.text() === ALREADY_LOST) {
      takenBack.alreadyLost += 1;
      return;
    }
    if (losing && /webgl|context/i.test(message.text())) lossReports.push(consoleReport(message));
    else pageErrors.push(consoleReport(message));
  });
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `renderer-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# renderer\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  await api(token, "POST", "/api/v1/agents", {
    id: PROFILE,
    name: "Echo renderer",
    command: state().fixture,
    args: ["lines"],
  });
  findings.webgl = await page.evaluate(() => {
    const context = document.createElement("canvas").getContext("webgl2");
    if (!context) return "no WebGL 2";
    return context.isContextLost() ? "a WebGL 2 context lost from the start" : "a working WebGL 2 context";
  });
});

test.afterAll(async () => {
  test.info().annotations.push({
    type: "renderer",
    description: JSON.stringify({ ...findings, lossReports: lossReports.length }),
  });
  console.log(`renderer findings: ${JSON.stringify({ ...findings, lossReports })}`);
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  await api(token, "DELETE", `/api/v1/agents/${PROFILE}`).catch(() => undefined);
  // Closing the page sends the workspace change it still had to save (`pagehide`), which can reach the
  // daemon after the read below; the daemon then refuses the reset as stale, and it is made again on the
  // workspace as it now is.
  for (let attempt = 1; ; attempt += 1) {
    const workspace = await api<Workspace>(token, "GET", "/api/v1/workspace");
    try {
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
      break;
    } catch (error) {
      if (attempt === 3 || !String(error).includes("(409)")) throw error;
    }
  }
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("a terminal whose WebGL context is lost is drawn without it and keeps working", async () => {
  test.setTimeout(30_000 + ROUNDS * PER_STEP_MS);
  const outcomes: string[] = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const name = `renderer round ${String(round).padStart(2, "0")}`;
    const session = await start(name);
    const terminal = await open(session, name);
    const before = await terminal.getAttribute("data-renderer");
    if (before === "webgl") {
      losing = true;
      const lost = await terminal.evaluate((element) => {
        let count = 0;
        for (const canvas of Array.from(element.querySelectorAll("canvas"))) {
          const gl = canvas.getContext("webgl2");
          const extension = gl?.getExtension("WEBGL_lose_context");
          if (extension && !gl?.isContextLost()) {
            extension.loseContext();
            count += 1;
          }
        }
        return count;
      });
      expect(lost, "the terminal had a WebGL canvas to lose").toBeGreaterThan(0);
      await expect(terminal).toHaveAttribute("data-renderer", "dom");
      losing = false;
    } else {
      expect(before, "without a working context, the terminal is drawn with the DOM").toBe("dom");
    }
    await typeAndSee(session, `after round ${String(round)}`);
    outcomes.push(`${before ?? "none"}→${(await terminal.getAttribute("data-renderer")) ?? "none"}`);
    await remove(session);
  }
  findings.rounds = outcomes;
});

test("many terminals at once each keep drawing and taking input", async () => {
  test.setTimeout(30_000 + MANY * PER_STEP_MS);
  const sessions: { session: Session; name: string }[] = [];
  for (let index = 1; index <= MANY; index += 1) {
    const name = `renderer many ${String(index).padStart(2, "0")}`;
    sessions.push({ session: await start(name), name });
  }
  losing = true;
  for (const { session, name } of sessions) await open(session, name);
  const renderers: Record<string, number> = {};
  for (const { session, name } of sessions) {
    await sessionItem(name).click();
    const terminal = terminalOf(session);
    await expect(terminal).toHaveAttribute("data-phase", "live");
    await typeAndSee(session, `typed in ${name}`);
    const renderer = (await terminal.getAttribute("data-renderer")) ?? "none";
    renderers[renderer] = (renderers[renderer] ?? 0) + 1;
  }
  losing = false;
  findings.many = renderers;
  for (const { session } of sessions) await remove(session);
});

test("the renderer pages logged no errors", async () => {
  const made = await page.evaluate(() => (window as Counted).webglContextsMade ?? 0);
  findings.contexts = { made, limit: WEBKIT_CONTEXTS, ...takenBack };
  expect(pageErrors).toEqual([]);
  expect(takenBack.tooMany, "WebKit takes a context back only beyond its limit").toBeLessThanOrEqual(
    Math.max(0, made - WEBKIT_CONTEXTS),
  );
  expect(takenBack.alreadyLost, "only a context taken back can be lost already").toBeLessThanOrEqual(
    takenBack.tooMany,
  );
});
