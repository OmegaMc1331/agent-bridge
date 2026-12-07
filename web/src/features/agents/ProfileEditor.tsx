import { CircleCheck, CircleX } from "lucide-react";
import { useEffect, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { AgentProfile, Availability, Preset } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code, FieldShell, TextAreaField, TextField } from "../../components/Field";
import { useApp } from "../../stores/app";
import { usableAdapters, useIntegrations } from "../../stores/integrations";
import { selectClass } from "../settings/TerminalSettings";
import { EnvironmentEditor, environmentInput, rowsFromProfile } from "./EnvironmentEditor";

export function parseArguments(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.length > 0);
}

export function ProfileEditorDialog({
  profile,
  preset,
  onClose,
}: {
  profile: AgentProfile | null;
  preset: Preset | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(profile?.name ?? preset?.name ?? "");
  const [command, setCommand] = useState(profile?.command ?? preset?.command ?? "");
  const [args, setArgs] = useState((profile?.args ?? []).join("\n"));
  const [envRows, setEnvRows] = useState(() => rowsFromProfile(profile?.env));
  const [check, setCheck] = useState<Availability | null>(profile?.availability ?? null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const environment = environmentInput(envRows);
  const setProfiles = useApp((state) => state.setProfileList);
  const [adapter, setAdapter] = useState(profile?.adapter ?? "");
  const integrations = useIntegrations((state) => state.integrations);
  const integrationsLoaded = useIntegrations((state) => state.loaded);
  const refreshIntegrations = useIntegrations((state) => state.refresh);
  useEffect(() => {
    if (!integrationsLoaded) void refreshIntegrations().catch(() => undefined);
  }, [integrationsLoaded, refreshIntegrations]);
  const adapters = usableAdapters(integrations);
  const current = integrations.find((item) => item.id === adapter);

  const validate = async () => {
    if (!command.trim() || environment.error) return;
    setChecking(true);
    try {
      setCheck(await api.agents.validate(command.trim(), environment.env, profile?.id));
      setError(null);
    } catch (failure) {
      setCheck(null);
      setError(failure instanceof ApiError ? failure.message : "Could not check the command.");
    } finally {
      setChecking(false);
    }
  };

  const submit = async () => {
    if (environment.error) return;
    setBusy(true);
    setError(null);
    const input = {
      id: profile ? undefined : preset?.id,
      name: name.trim(),
      command: command.trim(),
      args: parseArguments(args),
      env: environment.env,
      adapter: adapter === "" ? null : adapter,
    };
    try {
      const saved = profile ? await api.agents.update(profile.id, input) : await api.agents.create(input);
      const app = useApp.getState();
      setProfiles([...app.profiles.filter((candidate) => candidate.id !== saved.id), saved]);
      app.notify(profile ? `Saved ${saved.name}.` : `Added ${saved.name}.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not save the agent.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={profile ? `Edit ${profile.name}` : "Add an agent"}
      description="An agent is any command-line program that runs in a terminal."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={!name.trim() || !command.trim() || Boolean(environment.error)}
          >
            {profile ? "Save" : "Add agent"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <TextField
          label="Name"
          value={name}
          maxLength={80}
          autoFocus
          placeholder="My agent"
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label="Command"
          value={command}
          mono
          placeholder="claude, codex, /path/to/agent"
          onChange={(event) => {
            setCommand(event.target.value);
            setCheck(null);
          }}
          onBlur={() => void validate()}
          hint="A program name looked up on your PATH, or a full path. It is never run through a shell."
          trailing={
            <Button onClick={() => void validate()} busy={checking} disabled={!command.trim()}>
              Check
            </Button>
          }
        />
        {check ? (
          check.status === "available" ? (
            <p className="flex items-center gap-1.5 text-xs text-accent">
              <CircleCheck size={13} /> Found <Code>{check.path}</Code>
              {check.kind === "batch" ? " (runs through cmd.exe)" : ""}
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-xs text-warn">
              <CircleX size={13} /> {check.message ?? "Not found."}
            </p>
          )
        ) : null}
        <TextAreaField
          label="Arguments"
          value={args}
          rows={3}
          placeholder={"--model\nsome-model"}
          onChange={(event) => setArgs(event.target.value)}
          hint="One argument per line, passed exactly as written."
        />
        <EnvironmentEditor
          rows={envRows}
          onChange={setEnvRows}
          profileId={profile?.id ?? null}
          inherited={profile?.inherited_overrides ?? []}
          error={environment.error}
        />
        <FieldShell
          label="Adapter"
          hint={
            adapters.length === 0 && !current
              ? "No adapter is turned on. Turn one on in Settings → Integrations to see what this agent reports."
              : "Reports what the agent says it is doing, for the sessions Agent Bridge starts with this profile."
          }
        >
          {({ id, describedBy }) => (
            <select
              id={id}
              aria-describedby={describedBy}
              value={adapter}
              onChange={(event) => setAdapter(event.target.value)}
              className={selectClass}
            >
              <option value="">None</option>
              {adapters.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.stability === "experimental" ? " (experimental)" : ""}
                </option>
              ))}
              {current && !adapters.includes(current) ? (
                <option value={current.id}>{current.name} (turned off)</option>
              ) : null}
            </select>
          )}
        </FieldShell>
        <Callout tone="info">
          Agent Bridge starts exactly this command. It never adds flags that skip the agent&apos;s own
          permission or approval prompts.
        </Callout>
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function DeleteProfileDialog({ profile, onClose }: { profile: AgentProfile; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    try {
      await api.agents.remove(profile.id);
      const app = useApp.getState();
      app.setProfileList(app.profiles.filter((candidate) => candidate.id !== profile.id));
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not delete the agent.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      destructive
      title={`Delete ${profile.name}?`}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            Delete agent
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-ink-muted">
        <p>Existing sessions keep the configuration they were started with and can still be restarted.</p>
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}
