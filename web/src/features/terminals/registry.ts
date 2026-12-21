import { type ISearchOptions, SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ITerminalOptions, Terminal } from "@xterm/xterm";

import type { TerminalPreferences } from "../../api/types";
import { DEFAULT_TERMINAL_PREFERENCES } from "../../api/types";
import { type ConnectionDiagnostics, type ConnectionState, TerminalConnection } from "./connection";
import { proposeSize } from "./fit";
import { insideBrackets, noTextNotice, pastesOnKey } from "./paste";
import { drawWithoutWebgl } from "./renderer";
import { SEARCH_HIGHLIGHT_LIMIT, type SearchFlags } from "./search";
import { setScrollback, terminalSink } from "./sink";
import { TERMINAL_FONT, themeFor } from "./theme";

export const MAX_HIDDEN_TERMINALS = 6;
const MIN_COLS = 20;
const MIN_ROWS = 5;
const HINT_DURATION = 2500;

export interface SearchResults {
  index: number;
  count: number;
}

const SEARCH_DECORATIONS: NonNullable<ISearchOptions["decorations"]> = {
  matchBackground: "#6b5310",
  matchBorder: "#6b5310",
  matchOverviewRuler: "#d29922",
  activeMatchBackground: "#c27c0e",
  activeMatchBorder: "#f0b429",
  activeMatchColorOverviewRuler: "#f0b429",
};

export interface ViewState {
  connection: ConnectionState | null;
  hint: boolean;
  renderer: "webgl" | "dom";
  resized: number;
}

export interface TerminalDiagnostics {
  sessionId: string;
  /** Which terminal this page made for the session, counting every terminal it made. */
  instance: number | null;
  mounts: number;
  unmounts: number;
  mounted: boolean;
  visible: boolean;
  renderer: ViewState["renderer"];
  cols: number | null;
  rows: number | null;
  buffer: "normal" | "alternate" | null;
  /** How often the terminal drew, when it last did, and whether xterm.js holds its drawing back because it
   * believes the terminal is off screen. */
  renders: number;
  lastRenderAt: number | null;
  drawingPaused: boolean | null;
  phase: ConnectionState["phase"] | null;
  connection: ConnectionDiagnostics | null;
  /** Kept only when a test reads screens (synthetic sessions): the terminal's state after each batch of
   * output it parsed, after each resize and after each change of one of its options, with where the
   * output stood. */
  parsed?: ParsedState[];
}

export interface ParsedState {
  why: "parsed" | "resized" | "option";
  /** The page's clock (`performance.now()`), in milliseconds. */
  time: number;
  at: number | null;
  cols: number;
  rows: number;
  buffer: "normal" | "alternate";
  wraps: boolean;
  /** The scrolling region of the active buffer, rows counted from 1. */
  region: string | null;
  /** For a change of option: its name and new value. */
  option?: string;
  first: string;
}

/** What xterm.js keeps out of its public interface and the parse log reads (tests only). */
interface CoreState {
  _core?: {
    buffer?: { scrollTop?: number; scrollBottom?: number };
    optionsService?: { onOptionChange?: (listener: (name: string) => void) => unknown };
  };
}

const PARSED_KEPT = 300;

declare global {
  interface Window {
    agentBridgeTerminals?: () => TerminalDiagnostics[];
    /** Set by tests before the page loads, to read what a terminal holds (synthetic sessions only). */
    agentBridgeReadScreens?: boolean;
    agentBridgeTerminalScreen?: (sessionId: string) => string[] | null;
  }
}

interface RenderServiceState {
  _core?: { _renderService?: { _isPaused?: boolean } };
}

let instances = 0;

let preferences: () => TerminalPreferences = () => DEFAULT_TERMINAL_PREFERENCES;
let notice: (message: string) => void = () => undefined;

export function terminalOptions(terminal: TerminalPreferences): ITerminalOptions {
  return {
    fontFamily: terminal.font_family ? `${terminal.font_family}, ${TERMINAL_FONT}` : TERMINAL_FONT,
    fontSize: terminal.font_size,
    lineHeight: terminal.line_height,
    letterSpacing: terminal.letter_spacing,
    cursorStyle: terminal.cursor_style,
    cursorBlink: terminal.cursor_blink,
    scrollback: terminal.scrollback_lines,
    theme: themeFor(terminal.theme).terminal,
  };
}

export class TerminalHandle {
  readonly sessionId: string;
  readonly element: HTMLDivElement;
  private term: Terminal | null = null;
  private searchAddon: SearchAddon | null = null;
  private searchMode = "";
  private readonly searchListeners = new Set<(results: SearchResults) => void>();
  private connection: TerminalConnection | null = null;
  private readonly listeners = new Set<(state: ViewState) => void>();
  private readonly initial: { cols: number; rows: number };
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private visible = false;
  private view: ViewState = { connection: null, hint: false, renderer: "webgl", resized: 0 };
  private instance: number | null = null;
  private readonly counters = { mounts: 0, unmounts: 0, renders: 0, lastRenderAt: null as number | null };
  private parsed: ParsedState[] | null = null;
  lastShown = 0;

  constructor(sessionId: string, size: { cols: number; rows: number }) {
    this.sessionId = sessionId;
    this.initial = size;
    this.element = document.createElement("div");
    this.element.className = "terminal-surface h-full w-full";
  }

  get state(): ViewState {
    return this.view;
  }

  get mounted(): boolean {
    return this.element.isConnected;
  }

  get terminal(): Terminal | null {
    return this.term;
  }

  diagnostics(): TerminalDiagnostics {
    const term = this.term;
    const paused = (term as unknown as RenderServiceState | null)?._core?._renderService?._isPaused;
    return {
      sessionId: this.sessionId,
      instance: this.instance,
      ...this.counters,
      mounted: this.mounted,
      visible: this.visible,
      renderer: this.view.renderer,
      cols: term?.cols ?? null,
      rows: term?.rows ?? null,
      buffer: term?.buffer.active.type ?? null,
      drawingPaused: typeof paused === "boolean" ? paused : null,
      phase: this.connection?.snapshot.phase ?? null,
      connection: this.connection?.diagnostics() ?? null,
      ...(this.parsed ? { parsed: [...this.parsed] } : {}),
    };
  }

  /** The rows on the terminal's screen as the terminal holds them, whatever it has drawn. */
  screen(): string[] | null {
    const term = this.term;
    if (!term) return null;
    const buffer = term.buffer.active;
    const rows: string[] = [];
    for (let index = 0; index < term.rows; index++) {
      rows.push((buffer.getLine(buffer.viewportY + index)?.translateToString(true) ?? "").trimEnd());
    }
    return rows;
  }

  subscribe(listener: (state: ViewState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  mount(host: HTMLElement): void {
    if (this.disposed) return;
    this.counters.mounts += 1;
    if (this.element.parentElement !== host) host.appendChild(this.element);
    this.lastShown = Date.now();
    if (!this.term) this.create();
  }

  unmount(host: HTMLElement): void {
    this.counters.unmounts += 1;
    if (this.element.parentElement === host) this.element.remove();
    this.setVisible(false);
    this.lastShown = Date.now();
    registry.trim();
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.connection?.setVisible(visible);
  }

  fit(): void {
    const term = this.term;
    const connection = this.connection;
    if (!term || !connection || !this.mounted) return;
    if (this.element.clientWidth === 0 || this.element.clientHeight === 0) return;
    if (!connection.snapshot.controller) return;
    const dimensions = proposeSize(term);
    if (!dimensions || !Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows)) return;
    connection.requestResize(Math.max(MIN_COLS, dimensions.cols), Math.max(MIN_ROWS, dimensions.rows));
  }

  focus(): void {
    this.term?.focus();
  }

  hasFocus(): boolean {
    const textarea = this.term?.textarea;
    return textarea !== undefined && document.activeElement === textarea;
  }

  selection(): string {
    return this.term?.hasSelection() ? this.term.getSelection() : "";
  }

  search(query: string, flags: SearchFlags, direction: "next" | "previous", incremental = false): boolean {
    const term = this.term;
    if (!term) return false;
    let addon = this.searchAddon;
    if (!addon) {
      addon = new SearchAddon({ highlightLimit: SEARCH_HIGHLIGHT_LIMIT });
      addon.onDidChangeResults(({ resultIndex, resultCount }) => {
        for (const listener of this.searchListeners) listener({ index: resultIndex, count: resultCount });
      });
      term.loadAddon(addon);
      this.searchAddon = addon;
    }
    const mode = [flags.caseSensitive, flags.wholeWord, flags.regex].join();
    if (mode !== this.searchMode) {
      addon.clearDecorations();
      this.searchMode = mode;
    }
    const options: ISearchOptions = { ...flags, incremental, decorations: SEARCH_DECORATIONS };
    return direction === "next" ? addon.findNext(query, options) : addon.findPrevious(query, options);
  }

  clearSearch(): void {
    this.searchAddon?.clearDecorations();
    this.term?.clearSelection();
    for (const listener of this.searchListeners) listener({ index: -1, count: 0 });
  }

  onSearchResults(listener: (results: SearchResults) => void): () => void {
    this.searchListeners.add(listener);
    return () => this.searchListeners.delete(listener);
  }

  takeControl(): void {
    this.connection?.takeControl();
  }

  reconnect(): void {
    this.connection?.reconnect();
  }

  retryNow(): void {
    this.connection?.retryNow();
  }

  apply(terminal: TerminalPreferences): void {
    const term = this.term;
    if (!term) return;
    const options = terminalOptions(terminal);
    for (const [key, value] of Object.entries(options)) {
      const name = key as keyof ITerminalOptions;
      if (name === "scrollback") setScrollback(term, value as number);
      else if (JSON.stringify(term.options[name]) !== JSON.stringify(value)) {
        Object.assign(term.options, { [name]: value });
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.connection?.dispose();
    this.connection = null;
    this.term?.dispose();
    this.term = null;
    this.searchAddon = null;
    this.searchListeners.clear();
    this.element.remove();
    this.listeners.clear();
  }

  private emit(patch: Partial<ViewState>): void {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener(this.view);
  }

  private showHint(): void {
    this.emit({ hint: true });
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.emit({ hint: false }), HINT_DURATION);
  }

  /** Every way to paste ends here: Ctrl+V, Ctrl+Shift+V, Cmd+V, the browser's menu, the middle button. The
   * browser hands the text over in the event itself, for the terminal that has the focus, so there is no
   * permission to ask for and no moment when the focus could move to another session. */
  private paste(event: ClipboardEvent, term: Terminal, connection: TerminalConnection): void {
    event.preventDefault();
    event.stopPropagation();
    if (!connection.writable) {
      const { phase, controller } = connection.snapshot;
      if (phase === "live" && !controller) this.showHint();
      else if (phase === "ended") notice("Nothing was pasted: this session has ended.");
      else notice("Nothing was pasted: this terminal is not connected.");
      return;
    }
    if (!event.clipboardData) {
      notice("Nothing was pasted: the browser gave no access to the clipboard.");
      return;
    }
    const text = event.clipboardData.getData("text/plain");
    if (text === "") {
      const message = noTextNotice(event.clipboardData.types);
      if (message) notice(message);
    }
    term.paste(term.modes.bracketedPasteMode ? insideBrackets(text) : text);
  }

  private copy(text: string): void {
    const failed = () => notice("Nothing was copied: the browser refused access to the clipboard.");
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(failed);
    else failed();
  }

  private create(): void {
    const term = new Terminal({
      ...terminalOptions(preferences()),
      cols: this.initial.cols,
      rows: this.initial.rows,
      allowProposedApi: true,
      macOptionIsMeta: true,
      drawBoldTextInBrightColors: false,
      allowTransparency: false,
      scrollOnUserInput: true,
    });
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    term.open(this.element);
    if (drawWithoutWebgl()) {
      this.view = { ...this.view, renderer: "dom" };
    } else {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          this.emit({ renderer: "dom" });
        });
        term.loadAddon(webgl);
      } catch {
        this.view = { ...this.view, renderer: "dom" };
      }
    }
    const connection = new TerminalConnection(this.sessionId, terminalSink(term), (next) =>
      this.emit({ connection: next }),
    );
    connection.setVisible(this.visible);
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const copy =
        (event.ctrlKey && event.shiftKey && event.code === "KeyC") ||
        (event.metaKey && event.code === "KeyC");
      if (copy && term.hasSelection()) {
        this.copy(term.getSelection());
        return false;
      }
      if (pastesOnKey(event, preferences().ctrl_v)) {
        // Left to the browser, which pastes: see paste(). A key held down pastes once.
        if (event.repeat) event.preventDefault();
        return false;
      }
      const live = connection.snapshot.phase === "live";
      if (live && !connection.snapshot.controller && !event.metaKey && event.key.length > 0) this.showHint();
      return true;
    });
    this.element.addEventListener("paste", (event) => this.paste(event, term, connection), true);
    term.onResize(() => this.emit({ resized: this.view.resized + 1 }));
    if (window.agentBridgeReadScreens === true) {
      const parsed: ParsedState[] = [];
      this.parsed = parsed;
      const core = (term as unknown as CoreState)._core;
      const note = (why: ParsedState["why"], option?: string) => {
        const buffer = term.buffer.active;
        const region = core?.buffer;
        parsed.push({
          why,
          time: Math.round(performance.now()),
          at: connection.diagnostics().applied,
          cols: term.cols,
          rows: term.rows,
          buffer: buffer.type,
          wraps: term.modes.wraparoundMode,
          region:
            typeof region?.scrollTop === "number" && typeof region.scrollBottom === "number"
              ? `${String(region.scrollTop + 1)}-${String(region.scrollBottom + 1)}`
              : null,
          ...(option === undefined ? {} : { option }),
          first: (buffer.getLine(buffer.viewportY)?.translateToString(true) ?? "").trimEnd(),
        });
        if (parsed.length > PARSED_KEPT) parsed.shift();
      };
      term.onWriteParsed(() => note("parsed"));
      term.onResize(() => note("resized"));
      core?.optionsService?.onOptionChange?.((name) => {
        const value: unknown = term.options[name as keyof ITerminalOptions];
        // Noted once the code that changed the option has finished: the state it leaves, not a moment
        // inside the change (setScrollback puts back what xterm.js resets).
        queueMicrotask(() => note("option", `${name}=${name === "theme" ? "…" : JSON.stringify(value)}`));
      });
    }
    term.onRender(() => {
      this.counters.renders += 1;
      this.counters.lastRenderAt = performance.now();
    });
    term.onData((input) => connection.sendInput(input));
    term.onBinary((input) => connection.sendBinary(input));
    this.term = term;
    this.connection = connection;
    instances += 1;
    this.instance = instances;
    connection.start();
  }
}

class Registry {
  private readonly handles = new Map<string, TerminalHandle>();

  acquire(sessionId: string, size: { cols: number; rows: number }): TerminalHandle {
    let handle = this.handles.get(sessionId);
    if (!handle) {
      handle = new TerminalHandle(sessionId, size);
      this.handles.set(sessionId, handle);
    }
    return handle;
  }

  get(sessionId: string): TerminalHandle | undefined {
    return this.handles.get(sessionId);
  }

  retain(open: ReadonlySet<string>): void {
    for (const [sessionId, handle] of this.handles) {
      if (!open.has(sessionId)) {
        handle.dispose();
        this.handles.delete(sessionId);
      }
    }
  }

  trim(): void {
    const hidden = [...this.handles.values()]
      .filter((handle) => !handle.mounted && handle.terminal !== null)
      .sort((a, b) => a.lastShown - b.lastShown);
    for (const handle of hidden.slice(0, Math.max(0, hidden.length - MAX_HIDDEN_TERMINALS))) {
      handle.dispose();
      this.handles.delete(handle.sessionId);
    }
  }

  setPreferenceSource(source: () => TerminalPreferences): void {
    preferences = source;
  }

  /** Where a terminal says that it could not copy or paste. */
  setNoticeTarget(target: (message: string) => void): void {
    notice = target;
  }

  applyPreferences(terminal: TerminalPreferences): void {
    for (const handle of this.handles.values()) handle.apply(terminal);
  }

  retryWaiting(): void {
    for (const handle of this.handles.values()) handle.retryNow();
  }

  get size(): number {
    return this.handles.size;
  }

  diagnostics(): TerminalDiagnostics[] {
    return [...this.handles.values()].map((handle) => handle.diagnostics());
  }

  disposeAll(): void {
    for (const handle of this.handles.values()) handle.dispose();
    this.handles.clear();
  }
}

export const registry = new Registry();

window.agentBridgeTerminals = () => registry.diagnostics();
if (window.agentBridgeReadScreens === true) {
  window.agentBridgeTerminalScreen = (sessionId) => registry.get(sessionId)?.screen() ?? null;
}
