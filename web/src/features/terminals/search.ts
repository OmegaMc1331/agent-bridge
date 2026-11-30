import { create } from "zustand";

export const MAX_PATTERN_LENGTH = 200;
export const SEARCH_HIGHLIGHT_LIMIT = 1000;

export interface SearchFlags {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

interface Frame {
  inner: boolean;
}

function skipClass(pattern: string, start: number): number {
  let index = start + 1;
  if (pattern[index] === "^") index += 1;
  if (pattern[index] === "]") index += 1;
  while (index < pattern.length && pattern[index] !== "]") index += pattern[index] === "\\" ? 2 : 1;
  return index;
}

function braceQuantifier(pattern: string, start: number): { end: number; repeats: boolean } | null {
  const match = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(start));
  if (!match) return null;
  const repeats = match[2] !== undefined && (match[3] === "" || Number(match[3]) > 1);
  return { end: start + match[0].length - 1, repeats };
}

export function hasNestedRepetition(pattern: string): boolean {
  const stack: Frame[] = [{ inner: false }];
  let closed: Frame | null = null;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    let justClosed: Frame | null = null;
    let repeats = false;
    if (char === "\\") {
      index += 1;
    } else if (char === "[") {
      index = skipClass(pattern, index);
    } else if (char === "(") {
      stack.push({ inner: false });
      if (pattern[index + 1] === "?") {
        index += 1;
        if (pattern[index + 1] === "<" && pattern[index + 2] !== "=" && pattern[index + 2] !== "!") {
          const end = pattern.indexOf(">", index);
          if (end !== -1) index = end;
        } else {
          index += 1;
        }
      }
    } else if (char === ")") {
      const frame = stack.length > 1 ? stack.pop() : undefined;
      if (frame) {
        justClosed = frame;
        const parent = stack.at(-1);
        if (parent && frame.inner) parent.inner = true;
      }
    } else if (char === "|") {
      const top = stack.at(-1);
      if (top && stack.length > 1) top.inner = true;
    } else if (char === "*" || char === "+") {
      repeats = true;
    } else if (char === "{") {
      const brace = braceQuantifier(pattern, index);
      if (brace) {
        index = brace.end;
        repeats = brace.repeats;
      }
    }
    if (repeats) {
      if (closed?.inner) return true;
      const top = stack.at(-1);
      if (top) top.inner = true;
    }
    if (char !== "?") closed = justClosed;
  }
  return false;
}

export function patternProblem(query: string, regex: boolean): string | null {
  if (query.length > MAX_PATTERN_LENGTH)
    return `Searches are limited to ${String(MAX_PATTERN_LENGTH)} characters.`;
  if (!regex) return null;
  try {
    new RegExp(query);
  } catch {
    return "This is not a valid regular expression.";
  }
  if (/\\[1-9]|\\k</.test(query)) return "Back-references are not supported.";
  if (hasNestedRepetition(query))
    return "A repeated group that repeats inside or has alternatives can freeze the page. Simplify the expression.";
  return null;
}

interface SearchState {
  session: string | null;
  request: number;
  flags: SearchFlags;
  open: (session: string) => void;
  close: () => void;
  setFlags: (patch: Partial<SearchFlags>) => void;
}

export const useTerminalSearch = create<SearchState>()((set) => ({
  session: null,
  request: 0,
  flags: { caseSensitive: false, wholeWord: false, regex: false },
  open: (session) => set((state) => ({ session, request: state.request + 1 })),
  close: () => set({ session: null }),
  setFlags: (patch) => set((state) => ({ flags: { ...state.flags, ...patch } })),
}));
