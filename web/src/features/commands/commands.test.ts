import { beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_WORKSPACE, type Session } from "../../api/types";
import { useApp } from "../../stores/app";
import { fuzzyMatch, rank } from "./fuzzy";
import { bindingFromEvent, bindingProblem, canonical, formatBinding, isAltGrText } from "./keys";
import { paletteItems, searchPalette } from "./Palette";
import { bindingsFor, commands, conflicts } from "./registry";

function key(init: KeyboardEventInit & { altGraph?: boolean }): KeyboardEvent {
  const event = new KeyboardEvent("keydown", init);
  if (init.altGraph)
    Object.defineProperty(event, "getModifierState", { value: (name: string) => name === "AltGraph" });
  return event;
}

function session(id: string, name: string, status: Session["status"] = "running"): Session {
  return {
    id,
    project_id: "project",
    agent_profile_id: "codex",
    name,
    launch_configuration: { profile_id: "codex", profile_name: "Codex", command: "codex", args: [], env: {} },
    cwd: "/work",
    repository_id: null,
    worktree_id: null,
    status,
    error: null,
    started_at: 1,
    ended_at: null,
    exit_code: null,
    exit_signal: null,
    process_id: 1,
    position: 0,
    created_at: 1,
    updated_at: 1,
    live: null,
    unread: false,
  };
}

describe("key combinations", () => {
  it("are read from key events in a fixed order", () => {
    expect(bindingFromEvent(key({ key: "P", code: "KeyP", ctrlKey: true, shiftKey: true }))).toBe(
      "Ctrl+Shift+P",
    );
    expect(bindingFromEvent(key({ key: "з", code: "KeyP", ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt+P");
    expect(bindingFromEvent(key({ key: "&", code: "Digit1", ctrlKey: true, altKey: true }))).toBe(
      "Ctrl+Alt+1",
    );
    expect(bindingFromEvent(key({ key: "PageDown", code: "PageDown", metaKey: true, altKey: true }))).toBe(
      "Alt+Meta+PageDown",
    );
    expect(bindingFromEvent(key({ key: "Shift", code: "ShiftLeft", shiftKey: true }))).toBeNull();
    expect(canonical("Mod+Shift+P", false)).toBe("Ctrl+Shift+P");
    expect(canonical("Shift+Mod+P", true)).toBe("Shift+Meta+P");
    expect(formatBinding("Mod+Alt+ArrowLeft", true)).toBe("Option+Cmd+←");
  });

  it("leave characters typed with AltGr to the terminal", () => {
    expect(isAltGrText(key({ key: "€", code: "KeyE", ctrlKey: true, altKey: true }))).toBe(true);
    expect(isAltGrText(key({ key: "@", code: "Digit0", ctrlKey: true, altKey: true }))).toBe(true);
    expect(isAltGrText(key({ key: "q", code: "KeyQ", altGraph: true }))).toBe(true);
    expect(isAltGrText(key({ key: "e", code: "KeyE", ctrlKey: true, altKey: true }))).toBe(false);
  });

  it("refuse keys that terminal programs need and flag browser keys", () => {
    for (const binding of [
      "Ctrl+C",
      "Ctrl+D",
      "Ctrl+Z",
      "Ctrl+R",
      "Ctrl+L",
      "Alt+B",
      "Alt+Shift+F",
      "ArrowUp",
      "Shift+A",
      "Ctrl+Shift+C",
      "Ctrl+Shift+V",
    ]) {
      expect(bindingProblem(binding, false)?.kind, binding).toBe("terminal");
    }
    expect(bindingProblem("Ctrl+Shift+N", false)?.kind).toBe("browser");
    expect(bindingProblem("Ctrl+Alt+S", false)).toBeNull();
    expect(bindingProblem("F2", false)).toBeNull();
  });
});

describe("commands", () => {
  it("have unique ids and default shortcuts that leave terminal keys alone", () => {
    const list = commands();
    expect(new Set(list.map((command) => command.id)).size).toBe(list.length);
    for (const command of list) {
      expect(command.id).toMatch(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/);
      if (command.shortcut) {
        expect(bindingProblem(command.shortcut, false)?.kind, command.id).not.toBe("terminal");
        expect(bindingProblem(command.shortcut, true)?.kind, command.id).not.toBe("terminal");
      }
    }
    expect(conflicts(bindingsFor({}, list)).size).toBe(0);
  });

  it("give supervision shortcuts that no browser keeps", () => {
    const list = commands().filter((command) => command.category === "Supervision" && command.shortcut);
    expect(list.map((command) => command.id)).toEqual(["supervision.show", "supervision.activity"]);
    for (const command of list) {
      expect(bindingProblem(command.shortcut ?? "", false), command.id).toBeNull();
      expect(bindingProblem(command.shortcut ?? "", true), command.id).toBeNull();
    }
    expect(bindingProblem("Mod+Alt+U", true)?.kind).toBe("browser");
    expect(bindingProblem("Mod+Alt+U", false)).toBeNull();
  });

  it("recognise reserved combinations whatever the modifier order", () => {
    expect(bindingProblem("Meta+Alt+I", true)?.kind).toBe("browser");
    expect(bindingProblem("Alt+Meta+I", true)?.kind).toBe("browser");
    expect(bindingProblem("Mod+Shift+N", true)?.kind).toBe("browser");
    expect(bindingProblem("Mod+Shift+P", true)?.kind).toBe("browser");
  });

  it("follow overrides and report conflicts", () => {
    const bindings = bindingsFor({ "group.split-right": "", "tab.close": "Mod+Alt+N" });
    expect(bindings.has("group.split-right")).toBe(false);
    expect([...conflicts(bindings).values()]).toEqual([["session.new", "tab.close"]]);
  });
});

describe("fuzzy matching", () => {
  it("prefers contiguous and word-start matches and keeps the original order on ties", () => {
    expect(fuzzyMatch("spr", "Split right")?.positions).toEqual([0, 1, 6]);
    expect(fuzzyMatch("xyz", "Split right")).toBeNull();
    const ranked = rank(["Split down", "Split right", "Restart session"], "split", (item) => item).map(
      ({ item }) => item,
    );
    expect(ranked).toEqual(["Split down", "Split right"]);
    expect(rank(["Close tab", "Close group"], "cg", (item) => item)[0]?.item).toBe("Close group");
    expect(rank(["a", "b"], "", (item) => item).map(({ item }) => item)).toEqual(["a", "b"]);
  });

  it("finds sessions and commands, with unavailable commands explained", () => {
    useApp.setState({
      sessions: { one: session("one", "Refactor auth"), two: session("two", "Docs pass", "exited") },
      projects: [],
      workspace: { ...DEFAULT_WORKSPACE, recent_sessions: ["two"] },
    });
    const items = paletteItems();
    const stop = items.find((item) => item.id === "session.stop");
    expect(stop?.disabled).toBe("No session is shown in the focused group.");
    expect(searchPalette(items, "refac")[0]?.item.id).toBe("open.one");
    const sessions = items.filter((item) => item.group === "Open session").map((item) => item.title);
    expect(sessions).toEqual(["Docs pass", "Refactor auth"]);
    expect(searchPalette(items, "zzzz")).toEqual([]);
  });
});

beforeEach(() => {
  useApp.setState({ preferences: { ...useApp.getState().preferences, shortcuts: {} } });
});
