import { Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import type { NotificationRule, RuleInput, RuleTrigger, ScopeKind } from "../../api/types";
import { RETENTION_CHOICES, SILENCE_CHOICES } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { useApp } from "../../stores/app";
import { useSupervision } from "../../stores/supervision";
import { permission, requestPermission } from "../supervision/desktop";
import { SCOPE_LABELS, TRIGGER_LABELS, silenceText, triggerText } from "../supervision/format";
import { Row, selectClass } from "./TerminalSettings";

const checkbox = "size-4 accent-[var(--color-accent)]";
const input =
  "h-8 w-20 rounded-md border border-line-strong bg-canvas px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40";

function inputOf(rule: NotificationRule): RuleInput {
  return {
    name: rule.name,
    trigger: rule.trigger,
    scope: rule.scope,
    center: rule.center,
    desktop: rule.desktop,
    enabled: rule.enabled,
    cooldown_seconds: rule.cooldown_seconds,
  };
}

function defaultTrigger(type: RuleTrigger["type"]): RuleTrigger {
  if (type === "cpu_above") return { type, percent: 200, seconds: 30 };
  if (type === "memory_above") return { type, mib: 2048, seconds: 30 };
  return { type } as RuleTrigger;
}

function ScopeChooser({
  scope,
  onChange,
}: {
  scope: RuleInput["scope"];
  onChange: (scope: RuleInput["scope"]) => void;
}) {
  const projects = useApp((state) => state.projects);
  const profiles = useApp((state) => state.profiles);
  const sessions = useApp((state) => state.sessions);
  const choices: Record<Exclude<ScopeKind, "all" | "worktree">, { id: string; name: string }[]> = {
    project: projects.map((project) => ({ id: project.id, name: project.name })),
    profile: profiles.map((profile) => ({ id: profile.id, name: profile.name })),
    session: Object.values(sessions).map((session) => ({ id: session.id, name: session.name })),
  };
  const kind = scope.kind;
  return (
    <span className="flex gap-1">
      <select
        aria-label="Applies to"
        className={`${selectClass} h-7 text-xs`}
        value={kind}
        onChange={(event) => {
          const next = event.target.value as ScopeKind;
          const first = next === "all" || next === "worktree" ? null : (choices[next][0]?.id ?? null);
          onChange({ kind: next, id: first });
        }}
      >
        {(["all", "project", "profile", "session"] as const).map((value) => (
          <option key={value} value={value}>
            {SCOPE_LABELS[value]}
          </option>
        ))}
      </select>
      {kind === "project" || kind === "profile" || kind === "session" ? (
        <select
          aria-label={SCOPE_LABELS[kind]}
          className={`${selectClass} h-7 max-w-40 text-xs`}
          value={scope.id ?? ""}
          onChange={(event) => onChange({ kind, id: event.target.value })}
        >
          {choices[kind].map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </select>
      ) : null}
    </span>
  );
}

function RuleRow({ rule }: { rule: NotificationRule }) {
  const saveRule = useSupervision((state) => state.saveRule);
  const deleteRule = useSupervision((state) => state.deleteRule);
  const report = useApp((state) => state.report);
  const save = (changes: Partial<RuleInput>) =>
    saveRule({ ...inputOf(rule), ...changes }, rule.id).catch((error: unknown) =>
      report(error, "Could not save the rule."),
    );
  const trigger = rule.trigger;
  return (
    <li className="flex flex-col gap-1.5 border-b border-line py-2 last:border-b-0" data-testid="rule">
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          className={checkbox}
          aria-label={`Use the rule ${rule.name}`}
          checked={rule.enabled}
          onChange={(event) => void save({ enabled: event.target.checked })}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-ink">{rule.name}</span>
          <span className="block text-xs text-ink-faint">
            {triggerText(trigger)} · {SCOPE_LABELS[rule.scope.kind]}
            {rule.cooldown_seconds ? ` · at most once per ${silenceText(rule.cooldown_seconds)}` : ""}
          </span>
        </span>
        <label className="flex items-center gap-1 text-xs text-ink-muted">
          <input
            type="checkbox"
            className={checkbox}
            checked={rule.desktop}
            onChange={(event) => void save({ desktop: event.target.checked })}
          />
          Desktop
        </label>
        {rule.builtin ? null : (
          <IconButton
            label={`Delete the rule ${rule.name}`}
            onClick={() =>
              void deleteRule(rule.id).catch((error: unknown) => report(error, "Could not delete the rule."))
            }
          >
            <Trash2 size={13} />
          </IconButton>
        )}
      </div>
      {trigger.type === "cpu_above" || trigger.type === "memory_above" ? (
        <div className="flex items-center gap-2 pl-6 text-xs text-ink-muted">
          <label className="flex items-center gap-1">
            Above
            <input
              type="number"
              className={input}
              min={1}
              defaultValue={trigger.type === "cpu_above" ? trigger.percent : trigger.mib}
              onBlur={(event) => {
                const value = Number(event.target.value);
                if (!Number.isFinite(value) || value <= 0) return;
                void save({
                  trigger:
                    trigger.type === "cpu_above"
                      ? { ...trigger, percent: value }
                      : { ...trigger, mib: value },
                });
              }}
            />
            {trigger.type === "cpu_above" ? "% of one core" : "MiB"}
          </label>
          <label className="flex items-center gap-1">
            for
            <input
              type="number"
              className={input}
              min={2}
              max={3600}
              defaultValue={trigger.seconds}
              onBlur={(event) => {
                const seconds = Math.round(Number(event.target.value));
                if (seconds >= 2 && seconds <= 3600) void save({ trigger: { ...trigger, seconds } });
              }}
            />
            seconds
          </label>
        </div>
      ) : null}
    </li>
  );
}

function NewRule({ onDone }: { onDone: () => void }) {
  const saveRule = useSupervision((state) => state.saveRule);
  const [type, setType] = useState<RuleTrigger["type"]>("silence");
  const [scope, setScope] = useState<RuleInput["scope"]>({ kind: "all", id: null });
  const [desktop, setDesktop] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const add = () => {
    setSaving(true);
    setError(null);
    saveRule({
      name: TRIGGER_LABELS[type],
      trigger: defaultTrigger(type),
      scope,
      center: true,
      desktop,
      enabled: true,
      cooldown_seconds: cooldown,
    })
      .then(onDone)
      .catch((failure: unknown) => {
        setSaving(false);
        setError(failure instanceof Error ? failure.message : "Could not save.");
      });
  };
  // Not a <form>: the settings dialog is one, and browsers do not let a submit
  // event leave a form nested in another, so it would reload the page.
  return (
    <div
      role="form"
      className="flex flex-col gap-2 rounded-md border border-line p-3"
      aria-label="New notification rule"
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="When"
          className={`${selectClass} h-7 text-xs`}
          value={type}
          onChange={(event) => setType(event.target.value as RuleTrigger["type"])}
        >
          {Object.entries(TRIGGER_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <ScopeChooser scope={scope} onChange={setScope} />
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            className={checkbox}
            checked={desktop}
            onChange={(event) => setDesktop(event.target.checked)}
          />
          Desktop notification
        </label>
        <label className="flex items-center gap-1">
          At most once per
          <select
            aria-label="Cooldown"
            className={`${selectClass} h-7 text-xs`}
            value={cooldown}
            onChange={(event) => setCooldown(Number(event.target.value))}
          >
            <option value={0}>event</option>
            {[60, 300, 900, 3600].map((seconds) => (
              <option key={seconds} value={seconds}>
                {silenceText(seconds)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <Button size="sm" variant="primary" busy={saving} onClick={add}>
          Add rule
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function SupervisionSettings() {
  const preferences = useApp((state) => state.preferences.supervision);
  const updatePreferences = useApp((state) => state.updatePreferences);
  const rules = useSupervision((state) => state.rules);
  const loadRules = useSupervision((state) => state.loadRules);
  const resetRules = useSupervision((state) => state.resetRules);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void loadRules();
  }, [loadRules]);
  const update = (patch: Partial<typeof preferences>) => void updatePreferences({ supervision: patch });
  const browser = permission();

  return (
    <div className="flex flex-col" data-testid="supervision-settings">
      <Row
        label="No output after"
        hint="A running session with no output for this long is shown as idle. It is still running."
      >
        <select
          aria-label="Silence threshold"
          className={selectClass}
          value={preferences.silence_seconds}
          onChange={(event) => update({ silence_seconds: Number(event.target.value) })}
        >
          {SILENCE_CHOICES.map((seconds) => (
            <option key={seconds} value={seconds}>
              {silenceText(seconds)}
            </option>
          ))}
        </select>
      </Row>
      <Row
        label="Measure CPU and memory"
        hint="Reads the processes of running sessions; every 2 s while shown, 10 s otherwise."
      >
        <input
          type="checkbox"
          aria-label="Measure CPU and memory"
          className={checkbox}
          checked={preferences.resource_sampling}
          onChange={(event) => update({ resource_sampling: event.target.checked })}
        />
      </Row>
      <Row
        label="Desktop notifications"
        hint={
          browser === "unsupported"
            ? "This browser cannot show them here."
            : browser === "denied"
              ? "The browser blocks them for this page; change it in the site settings."
              : "Shown when the Agent Bridge tab is not in view, for rules that ask for them."
        }
      >
        <input
          type="checkbox"
          aria-label="Desktop notifications"
          className={checkbox}
          disabled={browser === "unsupported"}
          checked={preferences.desktop_notifications}
          onChange={(event) => {
            const enabled = event.target.checked;
            if (enabled && browser === "default") void requestPermission();
            update({ desktop_notifications: enabled });
          }}
        />
      </Row>
      <Row label="Keep history for" hint="Events, notifications and runs older than this are removed.">
        <select
          aria-label="Retention"
          className={selectClass}
          value={preferences.retention_days}
          onChange={(event) => update({ retention_days: Number(event.target.value) })}
        >
          {RETENTION_CHOICES.map((days) => (
            <option key={days} value={days}>
              {days} days
            </option>
          ))}
        </select>
      </Row>
      <div className="flex items-center justify-between pb-1 pt-4">
        <h3 className="text-sm font-medium text-ink">Notification rules</h3>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => setAdding(true)}>
            Add
          </Button>
          <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={() => void resetRules()}>
            Restore defaults
          </Button>
        </div>
      </div>
      <p className="pb-2 text-xs text-ink-faint">
        Rules only create notifications. They never stop, restart or send anything to a session.
      </p>
      {adding ? <NewRule onDone={() => setAdding(false)} /> : null}
      <ul aria-label="Notification rules">
        {rules.map((rule) => (
          <RuleRow key={`${rule.id}-${rule.updated_at}`} rule={rule} />
        ))}
      </ul>
    </div>
  );
}
