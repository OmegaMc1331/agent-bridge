import { describe, expect, it } from "vitest";

import { insideBrackets, noTextNotice, pastesOnKey } from "./paste";

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", init);
}

describe("Ctrl+V", () => {
  const ctrlV = key({ key: "v", code: "KeyV", ctrlKey: true });

  it("pastes on Windows and Linux unless it is sent to the terminal", () => {
    expect(pastesOnKey(ctrlV, "paste", false)).toBe(true);
    expect(pastesOnKey(ctrlV, "send", false)).toBe(false);
  });

  it("belongs to the program on macOS, whatever the preference says", () => {
    expect(pastesOnKey(ctrlV, "paste", true)).toBe(false);
    expect(pastesOnKey(key({ key: "v", code: "KeyV", metaKey: true }), "paste", true)).toBe(false);
  });

  it("follows the keyboard layout", () => {
    // Caps Lock, a Cyrillic layout, and Dvorak, where the key labelled V types K.
    expect(pastesOnKey(key({ key: "V", code: "KeyV", ctrlKey: true }), "paste", false)).toBe(true);
    expect(pastesOnKey(key({ key: "м", code: "KeyV", ctrlKey: true }), "paste", false)).toBe(true);
    expect(pastesOnKey(key({ key: "k", code: "KeyV", ctrlKey: true }), "paste", false)).toBe(false);
    expect(pastesOnKey(key({ key: "v", code: "Period", ctrlKey: true }), "paste", false)).toBe(true);
  });

  it("is the only key taken from the terminal", () => {
    for (const init of [
      { key: "V", code: "KeyV", ctrlKey: true, shiftKey: true },
      { key: "v", code: "KeyV", ctrlKey: true, altKey: true },
      { key: "v", code: "KeyV", altKey: true },
      { key: "v", code: "KeyV" },
      ...["c", "d", "r", "z"].map((letter) => ({
        key: letter,
        code: `Key${letter.toUpperCase()}`,
        ctrlKey: true,
      })),
      { key: "@", code: "Digit0", ctrlKey: true, altKey: true },
      { key: "Escape", code: "Escape" },
      { key: "ArrowUp", code: "ArrowUp", ctrlKey: true },
      { key: "Insert", code: "Insert", ctrlKey: true },
    ]) {
      expect(pastesOnKey(key(init), "paste", false), JSON.stringify(init)).toBe(false);
    }
  });
});

describe("pasted text", () => {
  it("is left as it is", () => {
    const text = "  first\r\n\tdéjà vu 🙂 \x1b[31m\n\n";
    expect(insideBrackets(text)).toBe(text);
  });

  it("cannot end a bracketed paste early", () => {
    const end = "\x1b[201~";
    for (const text of [`a${end}\rrm`, `${end}${end}`, `\x1b${end}`, `\x1b[20${end}1~`]) {
      expect(insideBrackets(text)).not.toContain(end);
    }
    expect(insideBrackets(`a${end}b`)).toBe("a\u241b[201~b");
  });
});

describe("a clipboard without text", () => {
  it("is reported, with the way to give an agent an image", () => {
    expect(noTextNotice([], false)).toContain("no text");
    expect(noTextNotice([], true)).toContain("no text");
    expect(noTextNotice(["Files"], false)).toContain("Send to terminal");
  });

  it("is not reported on macOS when it holds an image, which the program may read", () => {
    expect(noTextNotice(["Files"], true)).toBeNull();
  });
});
