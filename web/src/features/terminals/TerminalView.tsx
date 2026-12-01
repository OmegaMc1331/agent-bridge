import { Eye, RotateCcw, Trash2, WifiOff } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { api } from "../../api/client";
import { type Session, isActive } from "../../api/types";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/Spinner";
import { useApp } from "../../stores/app";
import { exitSummary } from "../sessions/status";
import { type TerminalHandle, type ViewState, registry } from "./registry";
import { onResizesReleased, resizesHeld } from "./resizeGate";
import { SearchBar } from "./SearchBar";
import { useTerminalSearch } from "./search";
import { themeFor } from "./theme";

export interface TerminalViewProps {
  session: Session;
  focused: boolean;
  visible: boolean;
  onFocus: () => void;
  onRestart: () => void;
  onDelete: () => void;
}

const RESIZE_DEBOUNCE = 90;

export function TerminalView({ session, focused, visible, onFocus, onRestart, onDelete }: TerminalViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<TerminalHandle | null>(null);
  const [view, setView] = useState<ViewState | null>(null);
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFocusRef = useRef(onFocus);
  const terminalPreferences = useApp((state) => state.preferences.terminal);
  const background = themeFor(terminalPreferences.theme).terminal.background;
  const sizeRef = useRef({ cols: session.live?.cols ?? 120, rows: session.live?.rows ?? 32 });
  const searchOpen = useTerminalSearch((state) => state.session === session.id);
  const searchRequest = useTerminalSearch((state) => state.request);

  useEffect(() => {
    onFocusRef.current = onFocus;
  });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const acquired = registry.acquire(session.id, sizeRef.current);
    acquired.mount(host);
    setHandle(acquired);
    setView(acquired.state);
    const unsubscribe = acquired.subscribe(setView);
    const onFocusIn = () => onFocusRef.current();
    host.addEventListener("focusin", onFocusIn);
    return () => {
      host.removeEventListener("focusin", onFocusIn);
      unsubscribe();
      acquired.unmount(host);
    };
  }, [session.id]);

  const scheduleFit = useCallback(() => {
    if (resizeTimer.current) clearTimeout(resizeTimer.current);
    resizeTimer.current = setTimeout(() => {
      resizeTimer.current = null;
      if (!resizesHeld()) handle?.fit();
    }, RESIZE_DEBOUNCE);
  }, [handle]);

  useEffect(() => onResizesReleased(scheduleFit), [scheduleFit]);

  useEffect(
    () => () => {
      if (resizeTimer.current) clearTimeout(resizeTimer.current);
    },
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new ResizeObserver(() => scheduleFit());
    observer.observe(host);
    return () => observer.disconnect();
  }, [scheduleFit]);

  const connection = view?.connection ?? null;
  useEffect(() => {
    if (connection?.phase === "live" && connection.controller) scheduleFit();
  }, [connection?.phase, connection?.controller, scheduleFit]);

  useEffect(() => {
    handle?.setVisible(visible);
    if (visible) scheduleFit();
  }, [handle, visible, scheduleFit]);

  useEffect(() => {
    scheduleFit();
  }, [terminalPreferences, scheduleFit]);

  const resized = view?.resized;
  const renderer = view?.renderer;
  useEffect(() => {
    scheduleFit();
  }, [resized, renderer, scheduleFit]);

  useEffect(() => {
    if (focused && visible && handle && !handle.hasFocus()) handle.focus();
  }, [focused, visible, handle]);

  const endedUnread = visible && session.unread && !isActive(session.status);
  useEffect(() => {
    if (!endedUnread) return;
    useApp.getState().setUnread(session.id, false);
    api.sessions.seen(session.id).catch(() => undefined);
  }, [endedUnread, session.id]);

  const phase = connection?.phase;
  useEffect(() => {
    if (phase !== "ended" || !isActive(session.status) || !handle) return;
    const timer = setTimeout(() => handle.reconnect(), 400);
    return () => clearTimeout(timer);
  }, [phase, session.status, session.started_at, handle]);

  const live = connection?.phase === "live";
  const readOnly = live && !connection.controller;
  const ended = connection?.phase === "ended";
  const hint = view?.hint ?? false;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" style={{ background }} onMouseDown={onFocus}>
      {connection?.phase === "reconnecting" ? (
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
        data-phase={connection?.phase ?? "connecting"}
        data-controller={connection?.controller ? "true" : "false"}
        data-size={connection ? `${String(connection.cols)}x${String(connection.rows)}` : undefined}
        data-renderer={view?.renderer ?? "webgl"}
      />
      {searchOpen && handle ? (
        <SearchBar
          key={handle.sessionId}
          handle={handle}
          request={searchRequest}
          onClose={() => useTerminalSearch.getState().close()}
        />
      ) : null}
      {!connection || (connection.phase === "connecting" && !connection.restored) ? (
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
          <Button size="sm" variant={hint ? "primary" : "secondary"} onClick={() => handle?.takeControl()}>
            Take control
          </Button>
        </div>
      ) : null}
      {ended ? (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-line bg-surface px-3 py-2 text-xs">
          <span
            className={`min-w-0 flex-1 ${
              connection.exit?.status === "failed"
                ? "text-danger"
                : connection.exit?.status === "interrupted"
                  ? "text-orange"
                  : "text-ink-muted"
            }`}
          >
            {exitSummary({
              status: connection.exit?.status ?? session.status,
              exit_code: connection.exit?.exit_code ?? session.exit_code,
              exit_signal: connection.exit?.exit_signal ?? session.exit_signal,
              error: connection.exit?.error ?? session.error,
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
