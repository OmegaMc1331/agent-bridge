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

/** The fields of an xterm.js buffer that a change of its scrollback resets. */
interface BufferPlace {
  scrollTop: number;
  scrollBottom: number;
  x: number;
  savedX: number;
}

/** Where xterm.js keeps its two buffers; not part of its public interface. */
interface InternalBuffers {
  _core?: { buffers?: { normal?: BufferPlace; alt?: BufferPlace } };
}

export interface ScrollbackTerminal {
  readonly options: { scrollback?: number };
}

/**
 * Changes how many lines of history the terminal keeps, and nothing the program set (FQ-F16).
 *
 * xterm.js 6 applies a new scrollback by resizing both buffers to the size they already have, which
 * also puts the scrolling region back to the whole screen and moves a cursor that waits to wrap back
 * into the last column, without a resize event. A program that set a region, as tmux does, then has
 * its next lines scrolled over the whole screen instead of its region, and the screen stays wrong
 * until the program sets the region again: the program was told of no change. Those fields are put
 * back as they were; the history is kept or trimmed to the new limit.
 */
export function setScrollback(term: ScrollbackTerminal, lines: number): void {
  if (term.options.scrollback === lines) return;
  const buffers = (term as unknown as InternalBuffers)._core?.buffers;
  const places = [buffers?.normal, buffers?.alt].flatMap((buffer) =>
    buffer
      ? [
          {
            buffer,
            kept: {
              scrollTop: buffer.scrollTop,
              scrollBottom: buffer.scrollBottom,
              x: buffer.x,
              savedX: buffer.savedX,
            },
          },
        ]
      : [],
  );
  term.options.scrollback = lines;
  for (const { buffer, kept } of places) Object.assign(buffer, kept);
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
