import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Browser, type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, root, signInLink, state } from "./env";
import { type Observer, browserToken, observe, typeInto } from "./terminal";
import { consoleReport, errorReport, isWebglLostReport } from "./report";

test.describe.configure({ mode: "serial" });

const RECORDINGS = ["vim", "tmux", "less"] as const;
const ESC = String.fromCharCode(27);
const QUITTING: Record<(typeof RECORDINGS)[number], string> = {
  vim: `${ESC}[?1049l`,
  tmux: `${ESC}[H${ESC}[2J`,
  less: `${ESC}[?1049l`,
};
type Name = (typeof RECORDINGS)[number] | "history";

/** What the page offers tests about its terminals. */
interface Diagnosed {
  agentBridgeReadScreens?: boolean;
  agentBridgeTerminals?: () => {
    sessionId: string;
    parsed?: {
      why: string;
      time: number;
      at: number | null;
      cols: number;
      rows: number;
      buffer: string;
      wraps: boolean;
      region: string | null;
      option?: string;
      first: string;
    }[];
  }[];
  agentBridgeTerminalScreen?: (sessionId: string) => string[] | null;
  /** Where the keyboard focus went and where typed text landed, kept by the test for FQ-F20. */
  agentBridgeFocusTrail?: { at: number; what: string }[];
  /** When each change of the preferences reached the page on the event stream (FQ-F16). */
  agentBridgePreferenceEvents?: { at: number; scrollback: number | null }[];
}

/** When the test changed the preferences, by the page's clock (FQ-F16). */
const preferenceChanges: { at: number; change: string }[] = [];

interface Project {
  id: string;
  name: string;
}

const NETWORK_REPORTS = [
  /WebSocket connection to .* failed/i,
  /WebSocket is closed before/i,
  /The connection to ws:\/\/.* was interrupted/i,
  /can.t establish a connection to the server/i,
];
// WebKit's report of a request to the daemon that the test's own reload cut short (as in
// e2e/reconnect.spec.ts): accepted only while the page reloads.
const CUT_REQUEST =
  /^Fetch API cannot load http:\/\/localhost:\d+\/api\/v1\/\S+ due to access control checks\.$/;
// The page's report of its own workspace save refused while it reloads: a save still being sent when the
// page is left is handed over again ("pagehide"), and the daemon refuses the second copy as already saved
// (v0.5.1, N-09). Accepted only while the page reloads.
const HANDOVER_REFUSED = /the server responded with a status of 409 \(Conflict\)/;
let reloading = false;

let browser: Browser;
let context: BrowserContext;
let page: Page;
let token = "";
let project: Project;
const sessions = {} as Record<Name, string>;
const observers = {} as Record<Name, Observer>;
const pageErrors: string[] = [];

// The first load of the page went unanswered for 90 s, rarely, in WebKit on macOS Intel, with rc.2 as with
// rc.3. When it takes more than 20 s, this lists the connections to the daemon's port with what each has
// queued (netstat) and has sent and received (nettop), before asking the daemon for the same page from
// here, at each loopback address, and listing the processes on the port: so that a recurrence says whether
// the browser sent its request and whether the daemon read it and answered.
function run(command: string, args: string[], port: number): string {
  try {
    const out = execFileSync(command, args, { encoding: "utf8", timeout: 10_000 });
    return out
      .split("\n")
      .filter(
        (line, index) => index < 2 || line.includes(`.${String(port)}`) || line.includes(`:${String(port)}`),
      )
      .join("\n");
  } catch (error) {
    return String(error);
  }
}

async function diagnoseSlowLoad(): Promise<void> {
  const { port } = state();
  const queued = run("netstat", ["-an", "-p", "tcp"], port);
  const flows = run("nettop", ["-m", "tcp", "-L", "1", "-x", "-n", "-J", "bytes_in,bytes_out"], port);
  const answers = await Promise.all(
    ["127.0.0.1", "[::1]", "localhost"].map(async (host) => {
      const began = Date.now();
      try {
        const response = await fetch(`http://${host}:${String(port)}/`, {
          signal: AbortSignal.timeout(5_000),
        });
        return `${host}: ${String(response.status)} after ${String(Date.now() - began)} ms`;
      } catch (error) {
        return `${host}: ${String(error)} after ${String(Date.now() - began)} ms`;
      }
    }),
  );
  const sockets = run("lsof", ["-nP", `-iTCP:${String(port)}`], port);
  console.log(
    [
      "the page took more than 20 s to load",
      `connections on the port, before the test's own requests:\n${queued}`,
      `bytes of each connection:\n${flows}`,
      `the daemon asked from the test:\n${answers.join("\n")}`,
      `processes on the port:\n${sockets}`,
    ].join("\n"),
  );
}

function watch(target: Page): Page {
  target.on("pageerror", (error) => {
    if (reloading && CUT_REQUEST.test(error.stack?.split("\n")[0] ?? "")) return;
    pageErrors.push(errorReport(error));
  });
  target.on("console", (message) => {
    if (message.type() !== "error") return;
    if (NETWORK_REPORTS.some((report) => report.test(message.text()))) return;
    if (reloading && CUT_REQUEST.test(message.text())) return;
    const refused =
      HANDOVER_REFUSED.test(message.text()) && message.location().url.endsWith("/api/v1/workspace");
    if (reloading && refused) return;
    if (!isWebglLostReport(message)) pageErrors.push(consoleReport(message));
  });
  return target;
}

function terminalOf(name: Name) {
  return page.locator(`[data-testid="terminal"][data-session="${sessions[name]}"]`);
}

function tab(name: Name) {
  return page.getByRole("tab", { name: new RegExp(`fidelity ${name}`) });
}

async function shown(name: Name): Promise<{ size: string | null; rows: string[] | null }> {
  return terminalOf(name).evaluate((host) => {
    const rows = host.querySelector(".xterm-rows");
    const size = host.getAttribute("data-size");
    const cols = Number(size?.split("x")[0] ?? 0);
    return {
      size,
      rows: rows
        ? [...rows.children].map((row) =>
            Array.from((row.textContent ?? "").replaceAll(String.fromCharCode(160), " "))
              .slice(0, cols)
              .join("")
              .trimEnd(),
          )
        : null,
    };
  });
}

async function difference(name: Name): Promise<string | null> {
  const observer = observers[name];
  const expected = await observer.viewport();
  const { cols, rows } = observer.size();
  const actual = await shown(name);
  if (actual.size !== `${String(cols)}x${String(rows)}`) {
    return `size ${String(actual.size)}, expected ${String(cols)}x${String(rows)}`;
  }
  if (!actual.rows) return "no rows rendered";
  for (let index = 0; index < Math.max(expected.length, actual.rows.length); index++) {
    if ((expected[index] ?? "") !== (actual.rows[index] ?? "")) {
      return `row ${String(index)}: ${JSON.stringify(actual.rows[index])}, expected ${JSON.stringify(expected[index])}`;
    }
  }
  return null;
}

async function expectFaithful(...names: Name[]) {
  for (const name of names) {
    await expect(terminalOf(name)).toHaveAttribute("data-phase", "live");
    await expect(terminalOf(name)).toHaveAttribute("data-renderer", "dom");
    await expect
      .poll(() => difference(name), { message: `${name} matches a terminal that never reconnected` })
      .toBeNull();
  }
}

async function settled(observer: Observer, ready: (rows: string[]) => boolean) {
  await expect
    .poll(
      async () => {
        const rows = await observer.viewport();
        const quiet = Date.now() - observer.quietSince();
        if (ready(rows) && quiet > 1_000) return "settled";
        return `quiet for ${String(quiet)} ms, screen ends with ${JSON.stringify(rows.filter(Boolean).slice(-3))}`;
      },
      { timeout: 30_000 },
    )
    .toBe("settled");
}

async function open(name: Name) {
  await page
    .getByRole("complementary", { name: "Projects" })
    .getByTestId("session-item")
    .filter({ hasText: `fidelity ${name}` })
    .click();
  await expect(tab(name)).toHaveAttribute("aria-selected", "true");
}

/** Starts noting each size the terminal's view takes, to tell a mismatch after a move what the view went
 * through. The view may not exist yet: a tab never shown has none. */
async function noteSizes(name: Name) {
  await page.evaluate((id) => {
    const seen: string[] = [];
    (window as unknown as { sizesSeen: string[] }).sizesSeen = seen;
    const selector = `[data-testid="terminal"][data-session="${id}"]`;
    const add = (size: string) => {
      if (seen.at(-1) !== size) seen.push(size);
    };
    const current = () => document.querySelector(selector)?.getAttribute("data-size") ?? "none";
    add(current());
    // A size set and replaced within one task comes as one callback: each record keeps the value it replaced.
    new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.type === "attributes" &&
          record.target instanceof Element &&
          record.target.matches(selector)
        ) {
          add(record.oldValue ?? "none");
        }
      }
      add(current());
    }).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["data-size"],
    });
  }, sessions[name]);
}

/**
 * What tells a view scrolled back from one that draws the wrong screen: the number of rows the view's
 * text is moved by against the live terminal's, and where the scroll bar stands.
 */
async function shiftAndScroll(name: Name): Promise<string> {
  const expected = await observers[name].viewport();
  const actual = (await shown(name)).rows ?? [];
  let shift = "no shift of up to 5 rows explains it";
  for (let by = -5; by <= 5; by++) {
    if (by === 0) continue;
    const pairs = actual.map((row, index) => [row, expected[index - by]] as const);
    const overlap = pairs.filter(([, other]) => other !== undefined);
    if (overlap.length > 0 && overlap.every(([row, other]) => row === other)) {
      shift = `its rows are the live terminal's moved ${by > 0 ? "down" : "up"} by ${String(Math.abs(by))}`;
      break;
    }
  }
  const scroll = await terminalOf(name).evaluate((host) => {
    const viewport = host.querySelector(".xterm-viewport");
    const slider = host.querySelector(".xterm-scrollable-element .scrollbar.vertical .slider");
    const bar = slider?.parentElement;
    const parts = [];
    if (viewport) {
      parts.push(
        `viewport scrollTop ${String(viewport.scrollTop)} of ${String(viewport.scrollHeight - viewport.clientHeight)}`,
      );
    }
    if (slider instanceof HTMLElement && bar instanceof HTMLElement) {
      parts.push(
        `slider at ${slider.style.top || "0"} height ${slider.style.height || "?"} in ${String(bar.clientHeight)}px`,
      );
    }
    return parts.join(", ") || "no scroll elements";
  });
  return `${shift}; ${scroll}`;
}

/**
 * Where a view that does not match went wrong: the rows that differ, whether a new connection's snapshot
 * (the daemon's screen) agrees with the view or with the terminal that never reconnected, and the view's
 * connection counters.
 */
async function whereTheViewWentWrong(name: Name): Promise<string> {
  const expected = await observers[name].viewport();
  const actual = (await shown(name)).rows ?? [];
  const differing = expected
    .map((row, index) => ({ index, row, view: actual[index] ?? "" }))
    .filter(({ row, view }) => row !== view);
  const lines = differing
    .slice(0, 8)
    .map(
      ({ index, row, view }) =>
        `  row ${String(index)}: view ${JSON.stringify(view)}, live ${JSON.stringify(row)}`,
    );
  const fresh = await observe(token, sessions[name]);
  let daemon: string[] = [];
  let offsets: string;
  try {
    await expect
      .poll(async () => (await fresh.viewport()).some((row) => row !== ""), { timeout: 5_000 })
      .toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    daemon = await fresh.viewport();
    // Where the output stands: for the terminal that never reconnected and for the new connection
    // (the view's own position is in its counters below).
    offsets = `the output's offset: ${String(observers[name].offset())} for the terminal that never reconnected, ${String(fresh.offset())} for a new connection`;
  } finally {
    fresh.close();
  }
  const same = (rows: string[]) =>
    rows.length === daemon.length && rows.every((row, index) => row === daemon[index]);
  const verdict = same(actual)
    ? "a new connection's snapshot shows what the view shows"
    : same(expected)
      ? "a new connection's snapshot shows what the live terminal shows"
      : "a new connection's snapshot matches neither";
  const { counters, held, parsed, preferenceEvents } = await page.evaluate((id) => {
    const diagnosed = window as unknown as Diagnosed;
    const all = diagnosed.agentBridgeTerminals?.();
    const terminal = all?.find((candidate) => candidate.sessionId === id) ?? null;
    const { parsed: log, ...rest } = terminal ?? { parsed: undefined };
    return {
      counters: JSON.stringify(terminal ? rest : null),
      held: diagnosed.agentBridgeTerminalScreen?.(id) ?? null,
      preferenceEvents: diagnosed.agentBridgePreferenceEvents ?? [],
      // Each batch the view's terminal parsed and each resize, with where the output stood.
      parsed: (log ?? []).map(
        (entry) =>
          `${String(entry.time)} ms, ${entry.why}${entry.option ? ` ${entry.option}` : ""} at ${String(entry.at)}: ${String(entry.cols)}x${String(entry.rows)} ${entry.buffer} rows ${entry.region ?? "?"}${entry.wraps ? "" : " without autowrap"}, first row ${JSON.stringify(entry.first.slice(0, 64))}`,
      ),
    };
  }, sessions[name]);
  const holds = !held
    ? "what the view's terminal holds is unknown"
    : same(held)
      ? "the view's terminal holds the program's screen: only its drawing is behind"
      : held.every((row, index) => row === (actual[index] ?? ""))
        ? "the view's terminal holds what it draws"
        : "the view's terminal holds neither the program's screen nor what it draws";
  const firstHeld = held
    ?.map((row, index) => ({ index, row }))
    .filter(({ row, index }) => row !== (daemon[index] ?? ""))
    .slice(0, 4)
    .map(({ index, row }) => `  row ${String(index)}: held ${JSON.stringify(row)}`);
  return [
    `${String(differing.length)} rows differ:`,
    ...lines,
    verdict,
    holds,
    ...(firstHeld ?? []),
    offsets,
    `resizes the terminal that never reconnected was told of: ${JSON.stringify(observers[name].resizes())}`,
    `the view's terminal: ${counters}`,
    `the test changed the preferences at: ${preferenceChanges.map((change) => `${String(change.at)} ms ${change.change}`).join(", ") || "never"}`,
    `the page's event stream brought preferences at: ${preferenceEvents.map((event) => `${String(event.at)} ms (scrollback ${String(event.scrollback)})`).join(", ") || "never"}`,
    "what the view's terminal parsed:",
    ...parsed.map((entry) => `  ${entry}`),
  ].join("\n");
}

async function sizesSeen(): Promise<string> {
  return page.evaluate(() => ((window as unknown as { sizesSeen?: string[] }).sizesSeen ?? []).join(" > "));
}

async function moveTab(name: Name, group: number) {
  await tab(name).click({ button: "right" });
  await page.getByRole("menuitem", { name: `Move to group ${String(group)}` }).click();
  await expect(
    page
      .getByTestId("group")
      .nth(group - 1)
      .getByRole("tab", { name: new RegExp(`fidelity ${name}`) }),
  ).toBeVisible();
}

async function search(name: Name, text: string, count: string) {
  await terminalOf(name).click();
  await page.keyboard.press("ControlOrMeta+Shift+F");
  const bar = page.getByTestId("terminal-search");
  const field = bar.getByRole("textbox", { name: "Find in terminal" });
  const opened = await page.evaluate(() => Math.round(performance.now()));
  await field.fill(text);
  try {
    await expect(bar.getByTestId("search-count")).toHaveText(count);
  } catch (error) {
    const seen = await page.evaluate((since) => {
      const focused = document.activeElement;
      return {
        field:
          (document.querySelector('[aria-label="Find in terminal"] input') as HTMLInputElement | null)
            ?.value ?? null,
        focused: focused?.classList.contains("xterm-helper-textarea")
          ? "a terminal's input"
          : `${focused?.tagName.toLowerCase() ?? "none"} ${focused?.getAttribute("aria-label") ?? ""}`.trim(),
        trail: ((window as unknown as Diagnosed).agentBridgeFocusTrail ?? [])
          .filter((entry) => entry.at >= since - 500)
          .map((entry) => `${String(entry.at - since)} ms: ${entry.what}`),
      };
    }, opened);
    throw new Error(
      `${(error as Error).message}\nThe search field holds ${JSON.stringify(seen.field)}; the focus is on ${seen.focused}; since the bar was opened:\n  ${seen.trail.join("\n  ")}`,
      { cause: error },
    );
  }
  await bar.getByRole("textbox", { name: "Find in terminal" }).press("Escape");
  await expect(bar).toBeHidden();
}

async function setTerminal(preferences: Record<string, number>) {
  await api(token, "PATCH", "/api/v1/preferences", { terminal: preferences });
  const at = await page?.evaluate(() => Math.round(performance.now())).catch(() => null);
  if (typeof at === "number") preferenceChanges.push({ at, change: JSON.stringify(preferences) });
}

async function start(name: Name, profile: string, ready: (rows: string[]) => boolean) {
  const session = await api<{ id: string }>(token, "POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: profile,
    name: `fidelity ${name}`,
    cols: 100,
    rows: 30,
  });
  sessions[name] = session.id;
  observers[name] = await observe(token, session.id);
  observers[name].type("\r");
  await settled(observers[name], ready);
}

test.beforeAll(async ({ playwright, browserName }) => {
  // Chromium's switches are for Chromium only: WebKit on Linux refuses to start with them.
  browser = await playwright[browserName].launch(
    browserName === "firefox"
      ? { firefoxUserPrefs: { "webgl.disabled": true } }
      : browserName === "chromium"
        ? {
            channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
            args: ["--disable-webgl", "--disable-webgl2"],
          }
        : {},
  );
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  // The fixtures are synthetic: the page may show what its terminals hold, to tell it from what they draw.
  await context.addInitScript(() => {
    (window as unknown as Diagnosed).agentBridgeReadScreens = true;
  });
  // FQ-F16: when each change of the preferences arrives on the page's event stream, to tell a late
  // delivery from a late application.
  await context.addInitScript(() => {
    const events: { at: number; scrollback: number | null }[] = [];
    (window as unknown as Diagnosed).agentBridgePreferenceEvents = events;
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!String(url).includes("/ws/v1/events")) return;
        this.addEventListener("message", (message: MessageEvent) => {
          if (typeof message.data !== "string" || !message.data.includes('"preferences_changed"')) return;
          const found = /"scrollback_lines":(\d+)/.exec(message.data);
          events.push({ at: Math.round(performance.now()), scrollback: found ? Number(found[1]) : null });
        });
      }
    };
  });
  // FQ-F20: once, in WebKit, the text typed into the search field was gone 5 ms later. Each focus
  // change and each insertion is noted, with the element it reached, to say where it went if it recurs.
  await context.addInitScript(() => {
    const trail: { at: number; what: string }[] = [];
    (window as unknown as Diagnosed).agentBridgeFocusTrail = trail;
    const name = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return "none";
      if (target.classList.contains("xterm-helper-textarea")) return "a terminal's input";
      const label = target.getAttribute("aria-label");
      return `${target.tagName.toLowerCase()}${label ? ` "${label}"` : ""}`;
    };
    const note = (what: string) => {
      trail.push({ at: Math.round(performance.now()), what });
      if (trail.length > 40) trail.shift();
    };
    document.addEventListener("focusin", (event) => note(`focus → ${name(event.target)}`), true);
    document.addEventListener(
      "input",
      (event) => {
        const field = event.target as HTMLInputElement | HTMLTextAreaElement | null;
        const kind = (event as Partial<InputEvent>).inputType ?? "input";
        note(`${kind} into ${name(event.target)}, ${String(field?.value?.length ?? 0)} characters in it`);
      },
      true,
    );
  });
  if (browserName === "webkit") {
    // WebKit has no switch to turn WebGL off: without a context, the terminals draw with the DOM.
    await context.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        kind: string,
        ...rest: unknown[]
      ) {
        if (kind === "webgl" || kind === "webgl2") return null;
        return (getContext as (this: HTMLCanvasElement, ...args: unknown[]) => RenderingContext | null).call(
          this,
          kind,
          ...rest,
        );
      } as typeof getContext;
    });
  }
  page = watch(await context.newPage());
  const slow = setTimeout(() => void diagnoseSlowLoad(), 20_000);
  try {
    await page.goto(signInLink());
  } finally {
    clearTimeout(slow);
  }
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  const path = join(state().home, `reconstruction-${browserName}`);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# reconstruction\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api<Project>(token, "POST", "/api/v1/projects", { path });
  for (const recording of RECORDINGS) {
    const recordingPath = join(root, "tests", "fidelity", `${recording}.bin`);
    const cut = readFileSync(recordingPath).lastIndexOf(QUITTING[recording]);
    expect(cut).toBeGreaterThan(0);
    await api(token, "POST", "/api/v1/agents", {
      id: `replay-${recording}`,
      name: `Replay ${recording}`,
      command: state().fixture,
      args: ["replay", recordingPath, String(cut)],
    });
  }
  await api(token, "POST", "/api/v1/agents", {
    id: "history-fidelity",
    name: "History",
    command: state().fixture,
    args: ["burst", "6000", "early"],
  });
  for (const recording of RECORDINGS) {
    await start(recording, `replay-${recording}`, (rows) => rows.some((row) => row.trim() !== ""));
  }
});

test.afterAll(async () => {
  for (const observer of Object.values(observers)) observer.close();
  await browser?.close();
  if (!token) return;
  await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  for (const profile of [...RECORDINGS.map((recording) => `replay-${recording}`), "history-fidelity"]) {
    await api(token, "DELETE", `/api/v1/agents/${profile}`).catch(() => undefined);
  }
  await setTerminal({ font_size: 13, scrollback_lines: 5_000 }).catch(() => undefined);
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
  });
  await api(token, "POST", "/api/v1/auth/logout").catch(() => undefined);
});

test("a view rebuilt after a tab change matches a live terminal", async () => {
  for (const recording of RECORDINGS) {
    await open(recording);
    await expectFaithful(recording);
  }
  for (const recording of ["vim", "tmux", "less", "vim"] as const) {
    await tab(recording).click();
    await expectFaithful(recording);
  }
});

test("views rebuilt after a group change and a maximize match a live terminal", async () => {
  await page.getByTestId("group").nth(0).getByRole("button", { name: "Split right" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await moveTab("less", 2);
  await expectFaithful("vim", "less");
  await page.getByTestId("group").nth(1).getByRole("button", { name: "Maximize group" }).click();
  await expect(page.getByTestId("group")).toHaveCount(1);
  await expectFaithful("less");
  await page.getByTestId("group").getByRole("button", { name: "Restore group" }).click();
  await expect(page.getByTestId("group")).toHaveCount(2);
  await expectFaithful("vim", "less");
});

test("views match a live terminal after repeated resizes and a font change", async () => {
  for (const [width, height] of [
    [1100, 760],
    [900, 640],
    [1300, 820],
    [1000, 700],
    [1400, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
  }
  await expectFaithful("vim", "less");
  const before = await terminalOf("vim").getAttribute("data-size");
  await setTerminal({ font_size: 16 });
  await expect.poll(() => terminalOf("vim").getAttribute("data-size")).not.toBe(before);
  await expectFaithful("vim", "less");
  await setTerminal({ font_size: 13 });
  await expect.poll(() => terminalOf("vim").getAttribute("data-size")).toBe(before);
  await expectFaithful("vim", "less");
});

test("history kept after the scrollback is increased is restored, and dropped history does not come back", async () => {
  await setTerminal({ scrollback_lines: 2_000 });
  await start("history", "history-fidelity", (rows) => rows.some((row) => row.includes("early READY")));
  await page.getByTestId("group").nth(0).click();
  await open("history");
  await expectFaithful("history");
  await search("history", "early 000001", "No results");
  await search("history", "early 005999", "1 of 1");

  await page.getByRole("button", { name: "Close tab fidelity history (the session keeps running)" }).click();
  await setTerminal({ scrollback_lines: 10_000 });
  for (let first = 0; first < 1_500; first += 100) {
    const numbers = Array.from({ length: 100 }, (_, index) => String(first + index).padStart(4, "0"));
    await typeInto(token, sessions.history, numbers.map((number) => `later ${number}\r`).join(""));
    const last = `LINE later ${numbers[numbers.length - 1]}`;
    await expect
      .poll(async () => (await observers.history.viewport()).some((row) => row === last))
      .toBe(true);
  }
  await settled(observers.history, (rows) => rows.includes("LINE later 1499"));

  await open("history");
  await expectFaithful("history");
  await search("history", "LINE later 0000", "1 of 1");
  await search("history", "early 000001", "No results");
});

test("every view rebuilt after reconnecting with several sessions running matches a live terminal", async () => {
  await noteSizes("tmux");
  await moveTab("tmux", 2);
  try {
    await expect
      .poll(
        async () => {
          const mismatch = await difference("tmux");
          if (mismatch === null) return null;
          return `${mismatch}; the view's sizes: ${await sizesSeen()}; ${await shiftAndScroll("tmux")}`;
        },
        { message: "tmux matches a terminal that never reconnected after its move" },
      )
      .toBeNull();
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await whereTheViewWentWrong("tmux")}`, {
      cause: error,
    });
  }
  await expectFaithful("tmux");
  reloading = true;
  try {
    await page.reload();
    await expect(page.getByTestId("group")).toHaveCount(2);
  } finally {
    reloading = false;
  }
  await expectFaithful("history", "tmux");
  await tab("vim").click();
  await tab("less").click();
  await expectFaithful("vim", "less");
  await tab("history").click();
  await expectFaithful("history");
  await search("history", "LINE later 0000", "1 of 1");
});

// FQ-F16: xterm.js puts the scrolling region back to the whole screen when the scrollback changes; a
// view must keep the region the program set (tmux keeps its status line out of it), in the browser's
// own build of xterm.js.
test("a change of the scrollback keeps the scrolling region a program set", async () => {
  // Measured on Windows 11: through ConPTY the view never received tmux's region (rows 1-45 only).
  test.skip(process.platform === "win32", "ConPTY does not pass a program's scrolling region on");
  await tab("tmux").click();
  await expectFaithful("tmux");
  const regions = (option: string | null) =>
    page.evaluate(
      ({ id, option }) => {
        const view = (window as unknown as Diagnosed)
          .agentBridgeTerminals?.()
          .find((terminal) => terminal.sessionId === id);
        return (view?.parsed ?? [])
          .filter((entry) => (option === null ? entry.why !== "option" : entry.option === option))
          .map(
            (entry) =>
              `${String(entry.cols)}x${String(entry.rows)} ${entry.buffer} rows ${entry.region ?? "?"}`,
          );
      },
      { id: sessions.tmux, option },
    );
  const seen = await regions(null);
  const before = seen.at(-1);
  expect(before, `the region tmux set, before the change (seen: ${[...new Set(seen)].join(", ")})`).toMatch(
    /^(\d+)x(\d+) alternate rows 1-(?!\2$)\d+$/,
  );
  await setTerminal({ scrollback_lines: 25_000 });
  await expect.poll(() => regions("scrollback=25000")).toEqual([before]);
  await expectFaithful("tmux");
});

test("the reconstruction pages logged no errors", () => {
  expect(pageErrors).toEqual([]);
});
