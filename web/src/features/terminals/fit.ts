import type { Terminal } from "@xterm/xterm";

export interface TerminalSize {
  cols: number;
  rows: number;
}

interface CellSize {
  width: number;
  height: number;
}

interface RenderedTerminal {
  _core?: { _renderService?: { dimensions?: { device?: { cell?: CellSize } } } };
}

const SCROLLBAR_WIDTH = 14;
const ROUNDING = 1e-6;

export function cellSize(term: Terminal, ratio = window.devicePixelRatio || 1): CellSize | null {
  const cell = (term as unknown as RenderedTerminal)._core?._renderService?.dimensions?.device?.cell;
  if (!cell || !(cell.width > 0) || !(cell.height > 0)) return null;
  return { width: cell.width / ratio, height: cell.height / ratio };
}

function pixels(value: string): number {
  return Number.parseInt(value, 10) || 0;
}

export function proposeSize(term: Terminal): TerminalSize | null {
  const element = term.element;
  const parent = element?.parentElement;
  if (!element || !parent) return null;
  const cell = cellSize(term);
  if (!cell) return null;
  const outer = window.getComputedStyle(parent);
  const inner = window.getComputedStyle(element);
  const scrollbar = term.options.scrollback === 0 ? 0 : term.options.overviewRuler?.width || SCROLLBAR_WIDTH;
  const height = pixels(outer.height) - pixels(inner.paddingTop) - pixels(inner.paddingBottom);
  const width =
    Math.max(0, pixels(outer.width)) - pixels(inner.paddingLeft) - pixels(inner.paddingRight) - scrollbar;
  return {
    cols: Math.max(2, Math.floor(width / cell.width + ROUNDING)),
    rows: Math.max(1, Math.floor(height / cell.height + ROUNDING)),
  };
}
