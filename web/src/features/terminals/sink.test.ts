import { Terminal } from "@xterm/headless";
import { describe, expect, it } from "vitest";

import { resizeKeepingHistory, setScrollback } from "./sink";

function write(term: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve));
}

function screen(term: Terminal): string[] {
  const buffer = term.buffer.active;
  return Array.from(
    { length: term.rows },
    (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "",
  );
}

function all(term: Terminal): string[] {
  const buffer = term.buffer.active;
  const lines = Array.from(
    { length: buffer.length },
    (_, row) => buffer.getLine(row)?.translateToString(true) ?? "",
  );
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

describe("resizing the browser terminal", () => {
  it("adds rows below the screen instead of pulling history back into it", async () => {
    const term = new Terminal({ cols: 10, rows: 5, scrollback: 100, allowProposedApi: true });
    for (let index = 0; index < 20; index += 1) await write(term, `line ${String(index)}\r\n`);
    await write(term, "$ ");
    const before = screen(term);
    const history = all(term);

    resizeKeepingHistory(term, 12, 8);
    await write(term, "");
    expect(screen(term).slice(0, 5)).toEqual(before);
    expect(screen(term).slice(5)).toEqual(["", "", ""]);
    expect(all(term)).toEqual(history);
    await write(term, "x");
    expect(screen(term)[4]).toBe("$ x");
    term.dispose();
  });

  it("leaves the alternate screen and shrinking to xterm", async () => {
    const term = new Terminal({ cols: 10, rows: 5, scrollback: 100, allowProposedApi: true });
    for (let index = 0; index < 20; index += 1) await write(term, `line ${String(index)}\r\n`);
    await write(term, "\x1b[?1049h\x1b[Hfull");
    resizeKeepingHistory(term, 10, 8);
    await write(term, "");
    expect(screen(term)[0]).toBe("full");
    await write(term, "\x1b[?1049l");
    resizeKeepingHistory(term, 10, 3);
    expect(term.rows).toBe(3);
    term.dispose();
  });
});

// FQ-F16: a terminal view moved while its preferences changed stayed two rows behind tmux in WebKit.
// The scrollback change reset the scrolling region tmux had set, in the middle of tmux's redraw.
describe("changing the scrollback of a running terminal", () => {
  // As tmux draws: the alternate screen, a scrolling region above its status line, lines that scroll
  // inside the region, then a line too long for the width, which wraps and scrolls it once more.
  const setUp = "\x1b[?1049h\x1b[H\x1b[2J\x1b[1;4r\x1b[4;1H";
  const output = ["a\r\n", "b\r\n", "c\r\n", "a line that wraps", "\r\nend"];

  async function drawn(change: ((term: Terminal) => void) | null): Promise<string[]> {
    const term = new Terminal({ cols: 10, rows: 6, scrollback: 100, allowProposedApi: true });
    await write(term, setUp);
    await write(term, output[0] ?? "");
    change?.(term);
    for (const part of output.slice(1)) await write(term, part);
    const rows = screen(term);
    term.dispose();
    return rows;
  }

  it("keeps the scrolling region the program set", async () => {
    const expected = await drawn(null);
    expect(await drawn((term) => setScrollback(term, 2_000))).toEqual(expected);
    expect(await drawn((term) => setScrollback(term, 10))).toEqual(expected);
  });

  it("keeps a cursor that waits to wrap at the end of a line", async () => {
    async function wrapped(change: ((term: Terminal) => void) | null): Promise<string[]> {
      const term = new Terminal({ cols: 10, rows: 4, scrollback: 100, allowProposedApi: true });
      await write(term, "0123456789");
      change?.(term);
      await write(term, "x");
      const rows = screen(term);
      term.dispose();
      return rows;
    }
    const expected = await wrapped(null);
    expect(expected.slice(0, 2)).toEqual(["0123456789", "x"]);
    expect(await wrapped((term) => setScrollback(term, 2_000))).toEqual(expected);
  });

  it("still keeps the history the new limit allows, and only that", async () => {
    const term = new Terminal({ cols: 10, rows: 4, scrollback: 100, allowProposedApi: true });
    for (let index = 0; index < 60; index += 1) await write(term, `line ${String(index)}\r\n`);
    setScrollback(term, 200);
    expect(term.options.scrollback).toBe(200);
    expect(all(term).length).toBe(60);
    setScrollback(term, 20);
    expect(term.options.scrollback).toBe(20);
    // The screen's 4 rows and 20 of history: the 60 lines and the empty one after them, less 37.
    expect(all(term)[0]).toBe("line 37");
    term.dispose();
  });
});
