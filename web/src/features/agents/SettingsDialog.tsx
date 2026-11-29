import { CircleCheck, CircleX, LogOut, Pencil, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { api } from "../../api/client";
import { storeToken } from "../../api/auth";
import type { CursorStyle, Preferences } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Code } from "../../components/Field";
import { useApp } from "../../stores/app";
import { type SettingsTab, openDialog, useDialogs } from "../../stores/dialogs";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "agents", label: "Agents" },
  { id: "about", label: "About" },
];

export function SettingsDialog({ tab: initial, onClose }: { tab: SettingsTab; onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>(initial);
  return (
    <Dialog title="Settings" onClose={onClose} width="lg" footer={<Button onClick={onClose}>Done</Button>}>
      <div className="flex min-h-96 gap-5">
        <nav aria-label="Settings sections" className="flex w-32 shrink-0 flex-col gap-0.5">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={tab === item.id ? "page" : undefined}
              onClick={() => setTab(item.id)}
              className={`rounded-md px-2.5 py-1.5 text-left text-sm ${
                tab === item.id ? "bg-hover text-ink" : "text-ink-muted hover:bg-hover/60 hover:text-ink"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          {tab === "terminal" ? <TerminalSettings /> : tab === "agents" ? <AgentSettings /> : <About />}
        </div>
      </div>
    </Dialog>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3 last:border-b-0">
      <div>
        <p className="text-sm text-ink">{label}</p>
        {hint ? <p className="text-xs text-ink-faint">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

const selectClass =
  "h-8 rounded-md border border-line-strong bg-canvas px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40";

function TerminalSettings() {
  const preferences = useApp((state) => state.workspace.preferences);
  const setPreferences = useApp((state) => state.setPreferences);
  const update = <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
    setPreferences({ [key]: value });
  return (
    <div>
      <Row label="Font size">
        <select
          aria-label="Font size"
          className={selectClass}
          value={preferences.terminal_font_size}
          onChange={(event) => update("terminal_font_size", Number(event.target.value))}
        >
          {[10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24].map((size) => (
            <option key={size} value={size}>
              {size} px
            </option>
          ))}
        </select>
      </Row>
      <Row label="Line height">
        <select
          aria-label="Line height"
          className={selectClass}
          value={preferences.terminal_line_height}
          onChange={(event) => update("terminal_line_height", Number(event.target.value))}
        >
          {[10, 11, 12, 13, 14, 15, 16].map((value) => (
            <option key={value} value={value}>
              {(value / 10).toFixed(1)}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Cursor">
        <div className="flex items-center gap-3">
          <select
            aria-label="Cursor style"
            className={selectClass}
            value={preferences.terminal_cursor_style}
            onChange={(event) => update("terminal_cursor_style", event.target.value as CursorStyle)}
          >
            <option value="block">Block</option>
            <option value="bar">Bar</option>
            <option value="underline">Underline</option>
          </select>
          <label className="flex items-center gap-1.5 text-sm text-ink-muted">
            <input
              type="checkbox"
              checked={preferences.terminal_cursor_blink}
              onChange={(event) => update("terminal_cursor_blink", event.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            Blink
          </label>
        </div>
      </Row>
      <Row label="Scrollback" hint="Lines kept in each open terminal in this browser.">
        <select
          aria-label="Scrollback"
          className={selectClass}
          value={preferences.terminal_scrollback}
          onChange={(event) => update("terminal_scrollback", Number(event.target.value))}
        >
          {[1000, 5000, 10000, 25000, 50000].map((lines) => (
            <option key={lines} value={lines}>
              {lines.toLocaleString("en-US")} lines
            </option>
          ))}
        </select>
      </Row>
      <Row label="Confirm before stopping" hint="Ask before ending or restarting a running agent.">
        <input
          type="checkbox"
          aria-label="Confirm before stopping"
          checked={preferences.confirm_before_stop}
          onChange={(event) => update("confirm_before_stop", event.target.checked)}
          className="size-4 accent-[var(--color-accent)]"
        />
      </Row>
    </div>
  );
}

function AgentSettings() {
  const profiles = useApp((state) => state.profiles);
  const presets = useApp((state) => state.presets);
  const missing = presets.filter((preset) => !profiles.some((profile) => profile.id === preset.id));
  const sorted = [...profiles].sort((a, b) => a.created_at - b.created_at);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-ink-muted">Agents you can start in a session.</p>
        <Button
          size="sm"
          icon={<Plus size={14} />}
          onClick={() => openDialog({ kind: "edit-profile", profile: null, preset: null })}
        >
          Add agent
        </Button>
      </div>
      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {sorted.map((profile) => (
          <li key={profile.id} className="flex items-center gap-3 px-3 py-2.5" data-testid="agent-row">
            {profile.availability.status === "available" ? (
              <CircleCheck size={15} className="shrink-0 text-accent" aria-label="Available" />
            ) : (
              <CircleX size={15} className="shrink-0 text-ink-faint" aria-label="Not found" />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{profile.name}</p>
              <p className="truncate font-mono text-[11px] text-ink-faint">
                {profile.availability.status === "available"
                  ? profile.availability.path
                  : (profile.availability.message ?? `${profile.command} not found`)}
              </p>
            </div>
            <IconButton
              label={`Edit ${profile.name}`}
              onClick={() => openDialog({ kind: "edit-profile", profile, preset: null })}
            >
              <Pencil size={14} />
            </IconButton>
            <IconButton
              label={`Delete ${profile.name}`}
              onClick={() => openDialog({ kind: "delete-profile", profile })}
            >
              <Trash2 size={14} />
            </IconButton>
          </li>
        ))}
      </ul>
      {missing.length > 0 ? (
        <div>
          <p className="mb-2 text-xs text-ink-faint">Built-in agents you removed:</p>
          <div className="flex flex-wrap gap-2">
            {missing.map((preset) => (
              <Button
                key={preset.id}
                size="sm"
                icon={<Plus size={13} />}
                onClick={() => openDialog({ kind: "edit-profile", profile: null, preset })}
              >
                {preset.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <p className="text-xs leading-5 text-ink-faint">
        Agent Bridge does not install agents or manage their accounts. Install each agent with its own
        installer and sign in with it once in a regular terminal if it asks you to.
      </p>
    </div>
  );
}

function About() {
  const status = useApp((state) => state.status);
  const refreshStatus = useApp((state) => state.refreshStatus);
  const setPhase = useApp((state) => state.setPhase);
  const closeAll = useDialogs((state) => state.closeAll);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refreshStatus().catch(() => undefined);
  }, [refreshStatus]);

  const signOut = async () => {
    setBusy(true);
    try {
      await api.logout();
    } catch {
      setBusy(false);
    }
    storeToken(null);
    closeAll();
    setPhase({ kind: "signed_out", reason: "no_token" });
  };

  const rows: [string, ReactNode][] = status
    ? [
        ["Version", status.version],
        ["Address", <Code key="url">{status.url}</Code>],
        ["Process", String(status.pid)],
        ["Platform", `${status.os} ${status.arch}`],
        ["Git", status.git.available ? (status.git.version ?? "available") : "not found"],
        ["Sessions", `${status.sessions.active} running, ${status.sessions.total} total`],
        ["Data", <Code key="data">{status.data_dir}</Code>],
        ["Logs", <Code key="logs">{status.log_dir}</Code>],
      ]
    : [];
  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="text-sm font-medium">Agent Bridge</p>
        <p className="text-xs text-ink-faint">One workspace. Independent agents.</p>
      </div>
      <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-faint">{label}</dt>
            <dd className="min-w-0 break-all text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-5 text-ink-faint">
        Everything stays on this computer. Agent Bridge only listens on the loopback interface and sends no
        telemetry.
      </p>
      <div>
        <Button variant="secondary" icon={<LogOut size={14} />} busy={busy} onClick={() => void signOut()}>
          Sign out of this browser
        </Button>
      </div>
    </div>
  );
}
