import { RotateCcw } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  type CtrlV,
  type CursorStyle,
  DEFAULT_PREFERENCES,
  DEFAULT_TERMINAL_PREFERENCES,
  SCROLLBACK_CHOICES,
  type TerminalPreferences,
  type ThemeName,
} from "../../api/types";
import { Button } from "../../components/Button";
import { useApp } from "../../stores/app";
import { IS_MAC } from "../commands/keys";
import { THEMES, themeFor } from "../terminals/theme";

export const selectClass =
  "h-8 rounded-md border border-line-strong bg-canvas px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40";

const FONT_FAMILY = /^[\p{L}\p{N} ,\-_.'"]{0,120}$/u;

export function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-line py-3 last:border-b-0">
      <div className="min-w-0">
        <p className="text-sm text-ink">{label}</p>
        {hint ? <p className="text-xs leading-5 text-ink-faint">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

function ThemeSwatch({ name }: { name: ThemeName }) {
  const theme = themeFor(name).terminal;
  const colors = [theme.red, theme.green, theme.yellow, theme.blue, theme.magenta, theme.cyan];
  return (
    <span
      className="flex h-5 items-center gap-0.5 rounded border border-line-strong px-1"
      style={{ background: theme.background }}
      aria-hidden="true"
    >
      <span className="mr-0.5 font-mono text-[10px]" style={{ color: theme.foreground }}>
        Aa
      </span>
      {colors.map((color, index) => (
        <span key={index} className="size-1.5 rounded-full" style={{ background: color }} />
      ))}
    </span>
  );
}

function FontFamilyField({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  const valid = FONT_FAMILY.test(draft.trim());
  const commit = () => {
    const next = draft.trim();
    if (valid && next !== value) onCommit(next);
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <input
        aria-label="Font family"
        aria-invalid={!valid}
        value={draft}
        maxLength={120}
        placeholder="Default monospace font"
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
        className={`h-8 w-56 rounded-md border bg-canvas px-2 font-mono text-xs text-ink focus:outline-none focus:ring-2 focus:ring-accent/40 ${
          valid ? "border-line-strong" : "border-danger/60"
        }`}
      />
      {!valid ? (
        <span className="text-[11px] text-danger">
          Letters, digits, spaces and , - _ . &apos; &quot; only.
        </span>
      ) : null}
    </div>
  );
}

export function TerminalSettings() {
  const preferences = useApp((state) => state.preferences);
  const updatePreferences = useApp((state) => state.updatePreferences);
  const terminal = preferences.terminal;
  const update = <K extends keyof TerminalPreferences>(key: K, value: TerminalPreferences[K]) =>
    void updatePreferences({ terminal: { [key]: value } });
  const changed =
    JSON.stringify(terminal) !== JSON.stringify(DEFAULT_TERMINAL_PREFERENCES) ||
    preferences.confirm_before_stop !== DEFAULT_PREFERENCES.confirm_before_stop;

  return (
    <div>
      <Row label="Theme">
        <div className="flex items-center gap-2">
          <ThemeSwatch name={terminal.theme} />
          <select
            aria-label="Theme"
            className={selectClass}
            value={terminal.theme}
            onChange={(event) => update("theme", event.target.value as ThemeName)}
          >
            {THEMES.map((theme) => (
              <option key={theme.name} value={theme.name}>
                {theme.label}
              </option>
            ))}
          </select>
        </div>
      </Row>
      <Row
        label="Font family"
        hint="A font installed on this computer. The default font is used when it is missing."
      >
        <FontFamilyField
          key={terminal.font_family}
          value={terminal.font_family}
          onCommit={(value) => update("font_family", value)}
        />
      </Row>
      <Row label="Font size">
        <select
          aria-label="Font size"
          className={selectClass}
          value={terminal.font_size}
          onChange={(event) => update("font_size", Number(event.target.value))}
        >
          {[9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32].map((size) => (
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
          value={terminal.line_height}
          onChange={(event) => update("line_height", Number(event.target.value))}
        >
          {[1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2].map((value) => (
            <option key={value} value={value}>
              {value.toFixed(1)}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Letter spacing">
        <select
          aria-label="Letter spacing"
          className={selectClass}
          value={terminal.letter_spacing}
          onChange={(event) => update("letter_spacing", Number(event.target.value))}
        >
          {[-2, -1, 0, 1, 2, 3, 4, 6, 8].map((value) => (
            <option key={value} value={value}>
              {value} px
            </option>
          ))}
        </select>
      </Row>
      <Row label="Cursor">
        <div className="flex items-center gap-3">
          <select
            aria-label="Cursor style"
            className={selectClass}
            value={terminal.cursor_style}
            onChange={(event) => update("cursor_style", event.target.value as CursorStyle)}
          >
            <option value="block">Block</option>
            <option value="bar">Bar</option>
            <option value="underline">Underline</option>
          </select>
          <label className="flex items-center gap-1.5 text-sm text-ink-muted">
            <input
              type="checkbox"
              checked={terminal.cursor_blink}
              onChange={(event) => update("cursor_blink", event.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            Blink
          </label>
        </div>
      </Row>
      <Row
        label="Scrollback"
        hint="Lines of history Agent Bridge keeps for each session, in the background service and in this browser, up to about 8 MiB of text. Older lines are dropped, so this is not a complete record. More lines use more memory."
      >
        <select
          aria-label="Scrollback"
          className={selectClass}
          value={terminal.scrollback_lines}
          onChange={(event) => update("scrollback_lines", Number(event.target.value))}
        >
          {SCROLLBACK_CHOICES.map((lines) => (
            <option key={lines} value={lines}>
              {lines.toLocaleString("en-US")} lines
            </option>
          ))}
        </select>
      </Row>
      {IS_MAC ? null : (
        <Row
          label="Ctrl+V behavior"
          hint="Send to terminal passes the key to the program, which some agents use to read an image from the clipboard. Ctrl+Shift+V always pastes text."
        >
          <select
            aria-label="Ctrl+V behavior"
            className={selectClass}
            value={terminal.ctrl_v}
            onChange={(event) => update("ctrl_v", event.target.value as CtrlV)}
          >
            <option value="paste">Paste text</option>
            <option value="send">Send to terminal</option>
          </select>
        </Row>
      )}
      <Row label="Confirm before stopping" hint="Ask before ending or restarting a running agent.">
        <input
          type="checkbox"
          aria-label="Confirm before stopping"
          checked={preferences.confirm_before_stop}
          onChange={(event) => void updatePreferences({ confirm_before_stop: event.target.checked })}
          className="size-4 accent-[var(--color-accent)]"
        />
      </Row>
      <div className="pt-4">
        <Button
          size="sm"
          variant="ghost"
          icon={<RotateCcw size={13} />}
          disabled={!changed}
          onClick={() => void updatePreferences({ terminal: null, confirm_before_stop: null })}
        >
          Reset terminal settings
        </Button>
      </div>
    </div>
  );
}
