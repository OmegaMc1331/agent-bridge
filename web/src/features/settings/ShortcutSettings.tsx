import { Keyboard, RotateCcw, TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button, IconButton } from "../../components/Button";
import { setRecordingShortcut } from "../../hooks/useShortcuts";
import { useApp } from "../../stores/app";
import { bindingFromEvent, bindingProblem, canonical, formatBinding, isAltGrText } from "../commands/keys";
import { type Command, bindingsFor, commands, conflicts } from "../commands/registry";

function Recorder({ command, onDone }: { command: Command; onDone: (binding: string | null) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const doneRef = useRef(onDone);
  const [message, setMessage] = useState("Press the new key combination. Esc cancels.");

  useEffect(() => {
    doneRef.current = onDone;
  });

  useEffect(() => {
    setRecordingShortcut(true);
    ref.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (isAltGrText(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        doneRef.current(null);
        return;
      }
      const binding = bindingFromEvent(event);
      if (!binding) return;
      const problem = bindingProblem(binding);
      if (problem?.kind === "terminal") {
        setMessage(`${formatBinding(binding)}: ${problem.message}`);
        return;
      }
      doneRef.current(binding);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      setRecordingShortcut(false);
    };
  }, []);

  return (
    <button
      ref={ref}
      type="button"
      onBlur={() => doneRef.current(null)}
      className="flex h-7 min-w-40 items-center gap-1.5 rounded-md border border-accent/60 bg-accent/10 px-2 text-left text-xs text-ink"
      aria-label={`Recording a shortcut for ${command.title}`}
    >
      <Keyboard size={13} className="shrink-0 text-accent" />
      <span className="truncate">{message}</span>
    </button>
  );
}

export function ShortcutSettings() {
  const overrides = useApp((state) => state.preferences.shortcuts);
  const updatePreferences = useApp((state) => state.updatePreferences);
  const list = useMemo(() => commands(), []);
  const bindings = useMemo(() => bindingsFor(overrides, list), [overrides, list]);
  const clashes = useMemo(() => conflicts(bindings), [bindings]);
  const [recording, setRecording] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLocaleLowerCase();
  const shown = list.filter(
    (command) =>
      needle === "" ||
      command.title.toLocaleLowerCase().includes(needle) ||
      command.category.toLocaleLowerCase().includes(needle) ||
      formatBinding(bindings.get(command.id) ?? "")
        .toLocaleLowerCase()
        .includes(needle),
  );

  const assign = (command: Command, binding: string) => {
    const value = canonical(binding);
    const owner = [...bindings].find(([id, current]) => current === value && id !== command.id)?.[0];
    const patch: Record<string, string | null> = {
      [command.id]: value === canonical(command.shortcut ?? "") ? null : binding,
    };
    if (owner) patch[owner] = "";
    void updatePreferences({ shortcuts: patch });
    if (owner) {
      const other = list.find((candidate) => candidate.id === owner);
      useApp
        .getState()
        .notify(
          `${formatBinding(binding)} was used by “${other?.title ?? owner}”, which now has no shortcut.`,
        );
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <input
          type="search"
          aria-label="Filter shortcuts"
          placeholder="Filter by command or key"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-accent/40"
        />
        <Button
          size="sm"
          variant="ghost"
          icon={<RotateCcw size={13} />}
          disabled={Object.keys(overrides).length === 0}
          onClick={() => void updatePreferences({ shortcuts: null })}
        >
          Reset all
        </Button>
      </div>
      <p className="text-xs leading-5 text-ink-faint">
        Keys that terminal programs need, such as Ctrl+C, Ctrl+D, Ctrl+R, Ctrl+L, arrows and Alt combinations,
        cannot be assigned. Shortcuts do nothing while a dialog is open, except the one that opens the
        commands.
      </p>
      <ul
        className="flex flex-col divide-y divide-line rounded-lg border border-line"
        aria-label="Keyboard shortcuts"
      >
        {shown.map((command) => {
          const binding = bindings.get(command.id) ?? "";
          const customized = Object.hasOwn(overrides, command.id);
          const problem = binding ? bindingProblem(binding) : null;
          const clash = binding ? clashes.get(binding) : undefined;
          return (
            <li
              key={command.id}
              className="flex items-center gap-3 px-3 py-2"
              data-testid="shortcut-row"
              data-command={command.id}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-ink">{command.title}</p>
                <p className="text-[11px] text-ink-faint">
                  {command.category}
                  {customized ? " · customized" : ""}
                </p>
                {problem ? (
                  <p className="flex items-center gap-1 text-[11px] text-warn">
                    <TriangleAlert size={11} /> {problem.message}
                  </p>
                ) : null}
                {clash ? (
                  <p className="flex items-center gap-1 text-[11px] text-danger">
                    <TriangleAlert size={11} /> Also assigned to{" "}
                    {clash
                      .filter((id) => id !== command.id)
                      .map((id) => list.find((candidate) => candidate.id === id)?.title ?? id)
                      .join(", ")}
                  </p>
                ) : null}
              </div>
              {recording === command.id ? (
                <Recorder
                  command={command}
                  onDone={(recorded) => {
                    setRecording(null);
                    if (recorded) assign(command, recorded);
                  }}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setRecording(command.id)}
                  aria-label={`Change the shortcut for ${command.title}`}
                  className="flex h-7 min-w-28 items-center justify-center rounded-md border border-line-strong bg-canvas px-2 text-xs text-ink-muted hover:border-ink-faint hover:text-ink"
                >
                  {binding ? <kbd className="font-sans">{formatBinding(binding)}</kbd> : "Not assigned"}
                </button>
              )}
              <IconButton
                label={`Remove the shortcut for ${command.title}`}
                disabled={!binding}
                onClick={() => void updatePreferences({ shortcuts: { [command.id]: "" } })}
              >
                <X size={13} />
              </IconButton>
              <IconButton
                label={`Restore the default shortcut for ${command.title}`}
                disabled={!customized}
                onClick={() => void updatePreferences({ shortcuts: { [command.id]: null } })}
              >
                <RotateCcw size={13} />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
