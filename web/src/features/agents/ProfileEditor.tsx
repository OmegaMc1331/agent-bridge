import { CircleCheck, CircleX } from "lucide-react";
import { useState } from "react";

import { ApiError, api } from "../../api/client";
import type { AgentProfile, Availability, Preset } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code, TextAreaField, TextField } from "../../components/Field";
import { useApp } from "../../stores/app";

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseArguments(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.length > 0);
}

export function parseEnvironment(text: string): { env: Record<string, string>; error: string | null } {
  const env: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) return { env, error: `Line ${index + 1}: use NAME=value.` };
    const name = line.slice(0, separator).trim();
    if (!ENV_NAME.test(name))
      return { env, error: `Line ${index + 1}: "${name}" is not a valid variable name.` };
    env[name] = line.slice(separator + 1);
  }
  return { env, error: null };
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
  const [envText, setEnvText] = useState(
    Object.entries(profile?.env ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
  );
  const [check, setCheck] = useState<Availability | null>(profile?.availability ?? null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const environment = parseEnvironment(envText);
  const setProfiles = useApp((state) => state.setProfileList);

  const validate = async () => {
    if (!command.trim() || environment.error) return;
    setChecking(true);
    try {
      setCheck(await api.agents.validate(command.trim(), environment.env));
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
        <TextAreaField
          label="Environment variables"
          value={envText}
          rows={3}
          placeholder="NAME=value"
          error={environment.error}
          onChange={(event) => setEnvText(event.target.value)}
          hint="Added on top of your normal environment. They are stored in plain text, so keep API keys and tokens out: agents read their own credentials."
        />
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
