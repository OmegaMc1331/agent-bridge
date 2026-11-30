import type { TerminalSink } from "./connection";

export interface ResizableTerminal {
  readonly cols: number;
  readonly rows: number;
  readonly buffer: {
    readonly active: {
      readonly type: "normal" | "alternate";
      readonly baseY: number;
      readonly cursorX: number;
      readonly cursorY: number;
    };
  };
  resize(cols: number, rows: number): void;
  write(data: string | Uint8Array, callback?: () => void): void;
  reset(): void;
}

export function resizeKeepingHistory(term: ResizableTerminal, cols: number, rows: number): void {
  if (cols !== term.cols) term.resize(cols, term.rows);
  if (rows === term.rows) return;
  const grows = rows > term.rows && term.buffer.active.type === "normal";
  const base = term.buffer.active.baseY;
  term.resize(cols, rows);
  const after = term.buffer.active;
  const pulled = base - after.baseY;
  if (!grows || pulled <= 0) return;
  const row = after.cursorY - pulled + 1;
  const col = Math.min(after.cursorX, cols - 1) + 1;
  term.write(`\x1b[${String(rows)};1H${"\n".repeat(pulled)}\x1b[${String(row)};${String(col)}H`);
}

export function terminalSink(term: ResizableTerminal): TerminalSink {
  return {
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    write: (data, callback) => term.write(data, callback),
    reset: () => term.reset(),
    resize: (cols, rows) => resizeKeepingHistory(term, cols, rows),
  };
}
