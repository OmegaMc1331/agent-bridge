import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { Eye, RotateCcw, Trash2, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { type Preferences, type Session, isActive } from "../../api/types";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/Spinner";
import { exitSummary } from "../sessions/status";
import { type ConnectionState, TerminalConnection } from "./connection";
import { TERMINAL_FONT, TERMINAL_THEME } from "./theme";

export interface TerminalViewProps {
  session: Session;
  preferences: Preferences;
  focused: boolean;
  visible: boolean;
  onFocus: () => void;
  onState?: (state: ConnectionState) => void;
  onRestart: () => void;
  onDelete: () => void;
}

const RESIZE_DEBOUNCE = 70;
const MIN_COLS = 20;
const MIN_ROWS = 5;

export function TerminalView({
  session,
  preferences,
  focused,
  visible,
  onFocus,
  onState,
  onRestart,
  onDelete,
}: TerminalViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const connectionRef = useRef<TerminalConnection | null>(null);
  const onStateRef = useRef(onState);
  const onFocusRef = useRef(onFocus);
  const preferencesRef = useRef(preferences);
  const initialSizeRef = useRef({ cols: session.live?.cols ?? 120, rows: session.live?.rows ?? 32 });
  const [state, setState] = useState<ConnectionState | null>(null);
  const [hint, setHint] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    onStateRef.current = onState;
    onFocusRef.current = onFocus;
    preferencesRef.current = preferences;
  });

  const fitNow = useCallback(() => {
    const fit = fitRef.current;
    const connection = connectionRef.current;
    const host = hostRef.current;
    if (!fit || !connection || !host || host.clientWidth === 0 || host.clientHeight === 0) return;
    if (!connection.snapshot.controller) return;
    const dimensions = fit.proposeDimensions();
    if (!dimensions || !Number.isFinite(dimensions.cols) || !Number.isFinite(dimensions.rows)) return;
    connection.requestResize(Math.max(MIN_COLS, dimensions.cols), Math.max(MIN_ROWS, dimensions.rows));
  }, []);

  const scheduleFit = useCallback(() => {
    if (resizeTimer.current) clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => {
      resizeTimer.current = null;
      fitNow();
    }, RESIZE_DEBOUNCE);
  }, [fitNow]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const initial = preferencesRef.current;
    const term = new Terminal({
      cols: initialSizeRef.current.cols,
      rows: initialSizeRef.current.rows,
      allowProposedApi: true,
      fontFamily: TERMINAL_FONT,
      fontSize: initial.terminal_font_size,
      lineHeight: initial.terminal_line_height / 10,
      cursorStyle: initial.terminal_cursor_style,
      cursorBlink: initial.terminal_cursor_blink,
      scrollback: initial.terminal_scrollback,
      theme: TERMINAL_THEME,
      macOptionIsMeta: true,
      drawBoldTextInBrightColors: false,
      allowTransparency: false,
      scrollOnUserInput: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    term.open(host);
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      host.dataset.renderer = "dom";
    }

    const connection = new TerminalConnection(session.id, term, (next) => {
      setState(next);
      onStateRef.current?.(next);
    });
    connectionRef.current = connection;
    termRef.current = term;
    fitRef.current = fit;

    const showHint = () => {
      setHint(true);
      if (hintTimer.current) clearTimeout(hintTimer.current);
      hintTimer.current = setTimeout(() => setHint(false), 2500);
    };
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const copy =
        (event.ctrlKey && event.shiftKey && event.code === "KeyC") ||
        (event.metaKey && event.code === "KeyC");
      if (copy && term.hasSelection()) {
        void navigator.clipboard?.writeText(term.getSelection()).catch(() => undefined);
        return false;
      }
      const live = connection.snapshot.phase === "live";
      if (live && !connection.snapshot.controller && !event.metaKey && event.key.length > 0) showHint();
      return true;
    });
    const data = term.onData((input) => connection.sendInput(input));
    const binary = term.onBinary((input) => connection.sendBinary(input));
    const textarea = term.textarea;
    const onTextareaFocus = () => onFocusRef.current();
    textarea?.addEventListener("focus", onTextareaFocus);
    connection.start();

    return () => {
      data.dispose();
      binary.dispose();
      textarea?.removeEventListener("focus", onTextareaFocus);
      connection.dispose();
      connectionRef.current = null;
      termRef.current = null;
      fitRef.current = null;
      if (hintTimer.current) clearTimeout(hintTimer.current);
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
      term.dispose();
    };
  }, [session.id]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new ResizeObserver(() => scheduleFit());
    observer.observe(host);
    return () => observer.disconnect();
  }, [scheduleFit]);

  useEffect(() => {
    if (state?.phase === "live" && state.controller) scheduleFit();
  }, [state?.phase, state?.controller, scheduleFit]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = preferences.terminal_font_size;
    term.options.lineHeight = preferences.terminal_line_height / 10;
    term.options.cursorStyle = preferences.terminal_cursor_style;
    term.options.cursorBlink = preferences.terminal_cursor_blink;
    term.options.scrollback = preferences.terminal_scrollback;
    scheduleFit();
  }, [
    preferences.terminal_font_size,
    preferences.terminal_line_height,
    preferences.terminal_cursor_style,
    preferences.terminal_cursor_blink,
    preferences.terminal_scrollback,
    scheduleFit,
  ]);

  useEffect(() => {
    if (focused && visible) termRef.current?.focus();
  }, [focused, visible]);

  useEffect(() => {
    if (visible) scheduleFit();
  }, [visible, scheduleFit]);

  const phase = state?.phase;
  useEffect(() => {
    if (phase !== "ended" || !isActive(session.status)) return;
    const timer = setTimeout(() => connectionRef.current?.reconnect(), 400);
    return () => clearTimeout(timer);
  }, [phase, session.status, session.started_at]);

  const live = state?.phase === "live";
  const readOnly = live && !state.controller;
  const ended = state?.phase === "ended";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-canvas" onMouseDown={onFocus}>
      {state?.phase === "reconnecting" ? (
        <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-2 bg-warn/12 py-1 text-xs text-warn">
          <WifiOff size={13} />
          Connection lost. Reconnecting…
        </div>
      ) : null}
      <div
        ref={hostRef}
        className="terminal-host min-h-0 flex-1 overflow-hidden"
        data-testid="terminal"
        data-session={session.id}
        data-phase={state?.phase ?? "connecting"}
        data-controller={state?.controller ? "true" : "false"}
      />
      {!state || (state.phase === "connecting" && !state.restored) ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-sm text-ink-muted">
          <Spinner size={14} />
          Connecting to terminal…
        </div>
      ) : null}
      {readOnly ? (
        <div className="flex shrink-0 items-center gap-3 border-t border-line bg-surface px-3 py-1.5 text-xs">
          <Eye size={14} className="text-info" />
          <span className={`flex-1 ${hint ? "text-ink" : "text-ink-muted"}`}>
            {hint
              ? "This window is view-only. Take control to type."
              : "View only. Another window is controlling this terminal."}
          </span>
          <Button
            size="sm"
            variant={hint ? "primary" : "secondary"}
            onClick={() => connectionRef.current?.takeControl()}
          >
            Take control
          </Button>
        </div>
      ) : null}
      {ended ? (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-line bg-surface px-3 py-2 text-xs">
          <span
            className={`min-w-0 flex-1 ${
              state.exit?.status === "failed"
                ? "text-danger"
                : state.exit?.status === "interrupted"
                  ? "text-orange"
                  : "text-ink-muted"
            }`}
          >
            {exitSummary({
              status: state.exit?.status ?? session.status,
              exit_code: state.exit?.exit_code ?? session.exit_code,
              exit_signal: state.exit?.exit_signal ?? session.exit_signal,
              error: state.exit?.error ?? session.error,
            })}
          </span>
          {!isActive(session.status) ? (
            <>
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={onDelete}>
                Delete
              </Button>
              <Button size="sm" variant="primary" icon={<RotateCcw size={13} />} onClick={onRestart}>
                Restart
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
