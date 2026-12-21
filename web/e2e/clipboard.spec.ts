import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

import { type BrowserContext, type Page, expect, test } from "@playwright/test";

import { api, git, signInLink, state } from "./env";
import { browserToken, waitForScreen } from "./terminal";

// What reaches a program when the user pastes: real key presses, the browser's own clipboard, and a program
// that writes the bytes its terminal gives it to a file. The text is copied with the keyboard from a text
// field, or, with AGENT_BRIDGE_E2E_SYSTEM_CLIPBOARD=1, put on the system's clipboard by another program and
// pasted in a browser with a window, which the qualification workflow does on its own machines.
test.describe.configure({ mode: "serial" });

const SYSTEM_CLIPBOARD = process.env.AGENT_BRIDGE_E2E_SYSTEM_CLIPBOARD === "1";
if (SYSTEM_CLIPBOARD) test.use({ launchOptions: { headless: false } });

interface Session {
  id: string;
  name: string;
}

interface Recorded extends Session {
  /** What the program has received so far. */
  received: () => Buffer;
}

const MAC = process.platform === "darwin";
const PROMPT = "Explique ce projet : première étape, cœur, naïveté 漢字 Ωμέγα 🙂👩‍💻";
const MULTILINE =
  "Fix the parser:\n\n  - keep  two  spaces\n\t- keep the tab\n  - déjà vu 🙂\nDo not commit.";
const START = "\x1b[200~";
const END = "\x1b[201~";
// The first of the keys that paste on this system.
const PASTE = MAC ? "Meta+V" : "Control+V";

let context: BrowserContext;
let page: Page;
let source: Page;
let token = "";
let folder = "";
let project: { id: string };
// Every key that pastes in this browser. Ctrl+Shift+V is the browser's own, and WebKit, as built for Windows
// and Linux, does not always have it.
let pasteKeys = [PASTE];
const profiles: string[] = [];
// The sessions of the test that runs.
const open: string[] = [];

const terminalOf = (target: Page, session: Session) =>
  target.locator(`[data-testid="terminal"][data-session="${session.id}"]`);
const toast = (text: string | RegExp) => page.getByRole("alert").filter({ hasText: text });

/**
 * Notes whether the page shows a text from now on. Some messages leave after a few seconds, before a slow
 * machine has answered the key press and looked for them.
 */
async function watchFor(text: string) {
  await page.evaluate((wanted) => {
    const target = window as unknown as { shownTexts?: Set<string> };
    const shown = (target.shownTexts ??= new Set());
    shown.delete(wanted);
    const timer = setInterval(() => {
      if (!document.body.innerText.includes(wanted)) return;
      shown.add(wanted);
      clearInterval(timer);
    }, 100);
  }, text);
  return () =>
    expect
      .poll(
        () =>
          page.evaluate(
            (wanted) => (window as unknown as { shownTexts?: Set<string> }).shownTexts?.has(wanted),
            text,
          ),
        { message: `the page shows "${text}"` },
      )
      .toBe(true);
}

async function preference(value: "paste" | "send" | null) {
  await api(token, "PATCH", "/api/v1/preferences", { terminal: { ctrl_v: value } });
}

/** A session of a profile whose program records its input, shown in the page with the focus in its terminal. */
async function start(name: string, profile: string, file: string): Promise<Recorded> {
  const session = await api<Session>(token, "POST", "/api/v1/sessions", {
    project_id: project.id,
    profile_id: profile,
    name,
    cols: 100,
    rows: 30,
  });
  open.push(session.id);
  await waitForScreen(token, session.id, (text) => text.includes("READY"));
  await show(session);
  return { ...session, received: () => (existsSync(file) ? readFileSync(file) : Buffer.alloc(0)) };
}

async function record(name: string, asksForBrackets = true): Promise<Recorded> {
  const id = `clipboard-${String(profiles.length)}`;
  const file = join(folder, `${id}.bin`);
  await api(token, "POST", "/api/v1/agents", {
    id,
    name: id,
    command: state().fixture,
    args: ["record", file, ...(asksForBrackets ? ["bracketed"] : [])],
  });
  profiles.push(id);
  return start(name, id, file);
}

async function show(session: Session) {
  await page.getByTestId("session-item").filter({ hasText: session.name }).click();
  const terminal = terminalOf(page, session);
  await expect(terminal).toHaveAttribute("data-phase", "live");
  await expect(terminal).toHaveAttribute("data-controller", "true");
  await terminal.click();
  await expect(terminal.locator("textarea")).toBeFocused();
}

/** Waits for what the program was sent, then long enough to see anything sent twice. */
async function expectReceived(session: Recorded, expected: string | Buffer) {
  const bytes = Buffer.from(expected);
  await expect
    .poll(() => session.received().length, { timeout: 90_000 })
    .toBeGreaterThanOrEqual(bytes.length);
  await page.waitForTimeout(400);
  const received = session.received();
  if (bytes.length < 2000) expect(received.toString("latin1")).toBe(bytes.toString("latin1"));
  expect(received.length).toBe(bytes.length);
  expect(received.equals(bytes)).toBe(true);
}

const bracketed = (text: string) => START + text.replaceAll("\n", "\r") + END;

function systemCopy(text: string) {
  if (process.platform === "win32") {
    const file = join(folder, "clipboard.txt");
    writeFileSync(file, text);
    const command = `Set-Clipboard -Value ([IO.File]::ReadAllText('${file.replaceAll("'", "''")}'))`;
    execFileSync("powershell", ["-NoProfile", "-Command", command]);
  } else if (MAC) {
    execFileSync("pbcopy", { input: text, env: { ...process.env, LC_CTYPE: "UTF-8" } });
  } else {
    // xclip stays to serve the text it holds.
    const child = spawn("xclip", ["-selection", "clipboard", "-in"], {
      stdio: ["pipe", "ignore", "ignore"],
      detached: true,
    });
    child.stdin.end(text);
    child.unref();
  }
}

/** Puts text on the clipboard from outside the page under test. */
async function copy(text: string) {
  if (SYSTEM_CLIPBOARD) {
    systemCopy(text);
    await page.waitForTimeout(500);
    return;
  }
  await source.bringToFront();
  await source.evaluate((value) => {
    const field = document.querySelector("textarea") as HTMLTextAreaElement;
    field.value = value;
    field.focus();
    field.select();
  }, text);
  await source.keyboard.press("ControlOrMeta+C");
  await page.bringToFront();
}

test.beforeAll(async ({ browser, browserName }) => {
  if (!MAC && browserName !== "webkit") pasteKeys = [PASTE, "Control+Shift+V"];
  context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  source = await context.newPage();
  await source.setContent("<textarea></textarea>");
  page = await context.newPage();
  await page.goto(signInLink());
  await expect(page.getByTestId("welcome")).toBeVisible();
  token = await browserToken(page);
  folder = mkdtempSync(join(state().home, `clipboard-${browserName}-`));
  const path = join(folder, "project");
  mkdirSync(path);
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "# clipboard\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  project = await api(token, "POST", "/api/v1/projects", { path });
});

test.beforeEach(({ browserName }) => {
  // On the hosted runners, which have no real graphics processor, WebKit can take five to ten seconds for a
  // click. What a test checks is the same; it only has more time.
  if (browserName === "webkit") test.setTimeout(600_000);
});

test.afterEach(async () => {
  // Terminals left open are drawn all the same, and a machine without a graphics processor slows down with
  // each of them until a window takes minutes to open.
  for (const id of open.splice(0)) {
    await api(token, "POST", `/api/v1/sessions/${id}/stop`).catch(() => undefined);
    await expect
      .poll(
        () =>
          api(token, "DELETE", `/api/v1/sessions/${id}`).then(
            () => "removed",
            (error: unknown) => String(error),
          ),
        { timeout: 30_000 },
      )
      .toBe("removed");
  }
});

test.afterAll(async () => {
  await context?.close();
  if (!token) return;
  if (project) {
    await api(token, "DELETE", `/api/v1/projects/${project.id}?stop_sessions=true`).catch(() => undefined);
  }
  for (const id of profiles) await api(token, "DELETE", `/api/v1/agents/${id}`).catch(() => undefined);
  await preference(null).catch(() => undefined);
});

test("nothing is typed when the clipboard is empty, and the page says so", async () => {
  test.skip(SYSTEM_CLIPBOARD, "the machine's clipboard may hold something");
  // Before anything is copied: this browser's clipboard starts empty.
  const session = await record("clip empty", false);
  for (const key of pasteKeys) {
    await page.keyboard.press(key);
    await expect(toast("the clipboard has no text")).toHaveCount(pasteKeys.indexOf(key) + 1);
  }
  await page.keyboard.press("x");
  await expectReceived(session, "x");
});

test("every way to paste gives the program the text once, whole, and nothing else", async () => {
  test.setTimeout(180_000);
  for (const text of [PROMPT, MULTILINE]) {
    await copy(text);
    for (const key of pasteKeys) {
      const session = await record(`clip ${key} ${String(profiles.length)}`);
      await page.keyboard.press(key);
      await expectReceived(session, bracketed(text));
    }
  }
});

test("the programs of the five built-in profiles get a paste alike", async () => {
  // Stand-ins with the agents' names, so that no account and no quota is used.
  const presets = await api<{ id: string; name: string; command: string }[]>(
    token,
    "GET",
    "/api/v1/agents/presets",
  );
  expect(presets.map(({ command }) => command)).toEqual(["codex", "claude", "opencode", "gemini", "agy"]);
  await copy(MULTILINE);
  for (const { id, name, command } of presets) {
    const program = join(folder, `${command}${extname(state().fixture)}`);
    const file = join(folder, `${command}.bin`);
    copyFileSync(state().fixture, program);
    const args = ["record", file, "bracketed"];
    await api(token, "PUT", `/api/v1/agents/${id}`, { id, name, command: program, args });
    try {
      const session = await start(`clip agent ${command}`, id, file);
      await page.keyboard.press(PASTE);
      await expectReceived(session, bracketed(MULTILINE));
    } finally {
      await api(token, "PUT", `/api/v1/agents/${id}`, { id, name, command, args: [] });
    }
  }
});

test("a program that did not ask for bracketed paste gets the text alone, without an Enter of its own", async () => {
  const session = await record("clip plain", false);
  await copy(MULTILINE);
  await page.keyboard.press(PASTE);
  await expectReceived(session, MULTILINE.replaceAll("\n", "\r"));
});

test("a key held down pastes once", async () => {
  test.skip(MAC, "Cmd+V repeats, as in every other text field");
  const session = await record("clip held");
  await copy(PROMPT);
  await page.keyboard.down("Control");
  for (let index = 0; index < 5; index++) await page.keyboard.down("v");
  await page.keyboard.up("v");
  await page.keyboard.up("Control");
  await expectReceived(session, bracketed(PROMPT));
});

test("text that holds the end of a bracketed paste cannot press keys", async () => {
  const session = await record("clip brackets");
  await copy(`safe${END}\nrm`);
  await page.keyboard.press(PASTE);
  await expectReceived(session, `${START}safe\u241b[201~\rrm${END}`);
});

test("a large prompt arrives whole", async () => {
  test.setTimeout(Math.max(test.info().timeout, 180_000));
  const session = await record("clip large");
  // More than three of the 64 KiB messages the page splits its input into.
  const text = Array.from({ length: 4000 }, (_, index) => `${String(index)} é漢🙂 ${"x".repeat(40)}`).join(
    "\n",
  );
  expect(Buffer.byteLength(text)).toBeGreaterThan(3 * 64 * 1024);
  await copy(text);
  await page.keyboard.press(PASTE);
  await expectReceived(session, bracketed(text));
});

test("a paste stays in its session when the tab changes at once", async () => {
  const first = await record("clip first tab");
  const second = await record("clip second tab");
  await copy(PROMPT);
  for (let index = 0; index < 5; index++) {
    await show(first);
    const before = first.received().length;
    // The keys that paste, then those that show the next tab, sent without waiting for the page.
    await Promise.all([
      page.keyboard.down("ControlOrMeta"),
      page.keyboard.down("v"),
      page.keyboard.up("v"),
      page.keyboard.down("Alt"),
      page.keyboard.down("PageDown"),
      page.keyboard.up("PageDown"),
      page.keyboard.up("Alt"),
      page.keyboard.up("ControlOrMeta"),
    ]);
    await expect(terminalOf(page, first)).toHaveCount(0);
    await expect.poll(() => first.received().length).toBe(before + Buffer.byteLength(bracketed(PROMPT)));
  }
  expect(second.received().length).toBe(0);
});

test("pasting needs no clipboard permission", async ({ browserName }) => {
  test.skip(browserName !== "chromium", "only Chromium lets a test refuse the permission");
  const session = await record("clip denied");
  await copy(PROMPT);
  const devtools = await context.newCDPSession(page);
  const { browserContextId } = (await devtools.send("Target.getTargetInfo")).targetInfo;
  for (const name of ["clipboard-read", "clipboard-write"]) {
    await devtools.send("Browser.setPermission", {
      permission: { name },
      setting: "denied",
      browserContextId,
    });
  }
  try {
    expect(await page.evaluate(() => navigator.clipboard.readText().then(String, () => "refused"))).toBe(
      "refused",
    );
    await page.keyboard.press(PASTE);
    await expectReceived(session, bracketed(PROMPT));
  } finally {
    await devtools.send("Browser.resetPermissions", { browserContextId });
  }
});

test("a copy the browser refuses is reported", async () => {
  const session = await record("clip copy refused");
  await page.evaluate(() => {
    const clipboard = navigator.clipboard;
    Object.assign(window, { restoreClipboard: () => Reflect.deleteProperty(clipboard, "writeText") });
    Object.defineProperty(clipboard, "writeText", {
      configurable: true,
      value: () => Promise.reject(new DOMException("refused", "NotAllowedError")),
    });
  });
  await terminalOf(page, session)
    .locator(".xterm-screen")
    .dblclick({ position: { x: 20, y: 8 } });
  const reported = await watchFor("Nothing was copied");
  await page.keyboard.press(MAC ? "Meta+C" : "Control+Shift+C");
  await reported();
  await page.evaluate(() => (window as unknown as { restoreClipboard: () => void }).restoreClipboard());
});

test("an image is not pasted, and the page says how an agent can read it", async ({ browserName }) => {
  const session = await record("clip image");
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const copied = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    canvas.getContext("2d")?.fillRect(0, 0, 8, 8);
    const image = new Promise<Blob>((done, fail) =>
      canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("no image")))),
    );
    return navigator.clipboard.write([new ClipboardItem({ "image/png": image })]).then(
      () => "",
      (error: unknown) => String(error),
    );
  });
  test.skip(copied !== "", `this browser does not let a test copy an image: ${copied}`);
  await terminalOf(page, session).click();
  await page.keyboard.press(PASTE);
  // The terminal's own answer to a paste without text, which a program may use to look for the image.
  await expectReceived(session, START + END);
  await expect(toast("holds an image or a file, not text")).toHaveCount(MAC ? 0 : 1);
});

test("a view-only terminal takes no paste and says how to type", async ({ browser }) => {
  const session = await record("clip view only");
  await copy(PROMPT);
  const other = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  try {
    const theirs = await other.newPage();
    await theirs.goto(signInLink());
    await theirs.getByTestId("session-item").filter({ hasText: session.name }).click();
    await expect(terminalOf(theirs, session)).toHaveAttribute("data-phase", "live");
    await theirs.getByRole("button", { name: "Take control" }).first().click();
    await expect(terminalOf(page, session)).toHaveAttribute("data-controller", "false");
    await terminalOf(page, session).click();
    for (const key of pasteKeys) {
      await expect(page.getByText("This window is view-only.")).toHaveCount(0);
      const explained = await watchFor("This window is view-only. Take control to type.");
      await page.keyboard.press(key);
      await explained();
    }
    await page.waitForTimeout(400);
    expect(session.received().length).toBe(0);
  } finally {
    await other.close();
  }
});

test("a terminal that is not connected, or has ended, takes no paste and says so", async () => {
  const session = await record("clip offline");
  await copy(PROMPT);
  let offline = true;
  await page.routeWebSocket(/\/ws\/v1\/sessions\//, (socket) => {
    if (offline) void socket.close();
    else socket.connectToServer();
  });
  await page.reload();
  const terminal = terminalOf(page, session);
  await expect(terminal).toHaveAttribute("data-phase", "reconnecting");
  await terminal.click();
  const disconnected = await watchFor("Nothing was pasted: this terminal is not connected.");
  await page.keyboard.press(PASTE);
  await disconnected();
  offline = false;
  await expect(terminal).toHaveAttribute("data-controller", "true", { timeout: 30_000 });
  await page.waitForTimeout(400);
  // Nothing was kept to be sent later.
  expect(session.received().length).toBe(0);

  await api(token, "POST", `/api/v1/sessions/${session.id}/stop`);
  await expect(terminal).toHaveAttribute("data-phase", "ended");
  await terminal.click();
  const ended = await watchFor("Nothing was pasted: this session has ended.");
  await page.keyboard.press(PASTE);
  await ended();
});

test("text fields and dialogs keep their own paste", async () => {
  const session = await record("clip fields");
  await copy(PROMPT);
  await page.keyboard.press("ControlOrMeta+Shift+F");
  const find = page.getByRole("textbox", { name: "Find in terminal" });
  await expect(find).toBeFocused();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(find).toHaveValue(PROMPT);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Shortcuts" })
    .click();
  const filter = settings.getByRole("searchbox", { name: "Filter shortcuts" });
  await filter.focus();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(filter).toHaveValue(PROMPT);
  await settings.getByRole("button", { name: "Done" }).click();
  expect(session.received().length).toBe(0);
});

test("the program keeps every other key", async () => {
  const session = await record("clip native keys");
  await copy(PROMPT);
  const keys: [string, string][] = [
    ["Control+C", "\x03"],
    ["Control+D", "\x04"],
    ["Control+R", "\x12"],
    ["Control+Z", "\x1a"],
    ["Alt+B", "\x1bb"],
    ["Alt+V", "\x1bv"],
    ["Escape", "\x1b"],
    ["ArrowUp", "\x1b[A"],
    ["Home", "\x1b[H"],
    ["v", "v"],
  ];
  let expected = "";
  for (const [key, bytes] of keys) {
    await page.keyboard.press(key);
    expected += bytes;
    await expectReceived(session, expected);
  }
  // Ctrl+Alt+V is how Windows reports AltGr+V: text on some layouts, never a paste.
  await page.keyboard.press("Control+Alt+V");
  await page.waitForTimeout(400);
  expect(session.received().toString()).not.toContain(PROMPT);
});

test("Ctrl+V can be sent to the terminal, in every window and after a reload", async ({ browserName }) => {
  const session = await record(`clip native ${browserName}`);
  await copy(PROMPT);
  if (MAC) {
    // There, Ctrl+V always belongs to the program, and the setting is not offered.
    await page.keyboard.press("Control+V");
    await expectReceived(session, "\x16");
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByLabel("Cursor style")).toBeVisible();
    await expect(settings.getByLabel("Ctrl+V behavior")).toHaveCount(0);
    await settings.getByRole("button", { name: "Done" }).click();
    return;
  }
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const choice = settings.getByLabel("Ctrl+V behavior");
  await expect(choice).toHaveValue("paste");
  await choice.selectOption({ label: "Send to terminal" });
  await expect
    .poll(async () => {
      const preferences = await api<{ terminal: { ctrl_v: string } }>(token, "GET", "/api/v1/preferences");
      return preferences.terminal.ctrl_v;
    })
    .toBe("send");
  await settings.getByRole("button", { name: "Done" }).click();
  await terminalOf(page, session).click();
  await page.keyboard.press("Control+V");
  let expected = "\x16";
  await expectReceived(session, expected);

  await page.reload();
  await expect(terminalOf(page, session)).toHaveAttribute("data-controller", "true");
  await terminalOf(page, session).click();
  await page.keyboard.press("Control+V");
  expected += "\x16";
  await expectReceived(session, expected);
  if (pasteKeys.includes("Control+Shift+V")) {
    await page.keyboard.press("Control+Shift+V");
    expected += bracketed(PROMPT);
    await expectReceived(session, expected);
  }

  // A change made elsewhere reaches a terminal already open.
  await preference("paste");
  await expect
    .poll(
      async () => {
        await page.getByRole("button", { name: "Settings" }).click();
        const value = await choice.inputValue();
        await settings.getByRole("button", { name: "Done" }).click();
        return value;
      },
      { timeout: 90_000 },
    )
    .toBe("paste");
  await terminalOf(page, session).click();
  await page.keyboard.press("Control+V");
  expected += bracketed(PROMPT);
  await expectReceived(session, expected);
});
