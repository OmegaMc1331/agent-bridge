import { Terminal } from "@xterm/headless";
import { describe, expect, it } from "vitest";

import { resizeKeepingHistory } from "./sink";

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
