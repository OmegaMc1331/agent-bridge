import { Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { IntegrationToken, TokenResources } from "../../api/types";
import { Button, IconButton } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code, FieldShell, TextField } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { useApp } from "../../stores/app";
import { useIntegrations } from "../../stores/integrations";
import { selectClass } from "../settings/TerminalSettings";
import { ago } from "../supervision/format";

const EXPIRY: { days: number | null; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
  { days: null, label: "Never" },
];

function date(at: number | null): string {
  return at === null ? "never" : new Date(at).toLocaleDateString();
}

function reach(resources: TokenResources, projectName: (id: string) => string): string {
  switch (resources.kind) {
    case "all":
      return "All projects";
    case "projects":
      return resources.ids.map(projectName).join(", ");
    case "worktree":
      return "One working tree";
    case "session":
      return "One session";
  }
}

export function TokensSettings() {
  const tokens = useIntegrations((state) => state.tokens);
  const loaded = useIntegrations((state) => state.loaded);
  const refresh = useIntegrations((state) => state.refresh);
  const report = useApp((state) => state.report);
  const projects = useApp((state) => state.projects);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<IntegrationToken | null>(null);
  const status = useApp((state) => state.status);
  const projectName = (id: string) =>
    projects.find((project) => project.id === id)?.name ?? "a removed project";

  useEffect(() => {
    void refresh().catch((error: unknown) => report(error, "Could not load the tokens."));
  }, [refresh, report]);

  const sorted = [...tokens].sort((a, b) => b.created_at - a.created_at);
  const remove = async (token: IntegrationToken) => {
    try {
      await api.tokens.remove(token.id);
      await refresh();
    } catch (error) {
      report(error, "Could not delete the token.");
    }
  };
  return (
    <div className="flex flex-col gap-4" data-testid="tokens-settings">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-ink-muted">
          Programs on this computer read Agent Bridge with a token, at{" "}
          <Code>
            {status ? `${status.url.replace(/\/$/, "")}/api/integrations/v1` : "/api/integrations/v1"}
          </Code>
          . Each token reads only what you allow.
        </p>
        <Button size="sm" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
          Create token
        </Button>
      </div>
      {!loaded ? (
        <Spinner />
      ) : sorted.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-sm text-ink-faint">
          No token yet.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {sorted.map((token) => (
            <li key={token.id} className="flex items-start gap-3 px-3 py-2.5" data-testid="token-row">
              <KeyRound size={15} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <span className="truncate">{token.name}</span>
                  {token.state !== "active" ? (
                    <span className="rounded border border-line-strong px-1.5 py-px text-[11px] font-normal text-ink-faint">
                      {token.state === "revoked" ? "Revoked" : "Expired"}
                    </span>
                  ) : null}
                </p>
                <p className="truncate text-[11px] text-ink-faint">
                  {reach(token.resources, projectName)} · {token.scopes.join(", ")}
                </p>
                <p className="text-[11px] text-ink-faint">
                  Created {date(token.created_at)} · expires {date(token.expires_at)} · last used{" "}
                  {ago(token.last_used_at)}
                </p>
              </div>
              {token.state === "active" ? (
                <Button size="sm" variant="ghost" onClick={() => setRevoking(token)}>
                  Revoke
                </Button>
              ) : (
                <IconButton label={`Delete ${token.name}`} onClick={() => void remove(token)}>
                  <Trash2 size={14} />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs leading-5 text-ink-faint">
        Agent Bridge keeps only a fingerprint of each token: it cannot show a token again. Tokens work only
        from this computer, never from a web page, and are never accepted in a URL.
      </p>
      {creating ? <CreateTokenDialog onClose={() => setCreating(false)} /> : null}
      {revoking ? <RevokeDialog token={revoking} onClose={() => setRevoking(null)} /> : null}
    </div>
  );
}

function CreateTokenDialog({ onClose }: { onClose: () => void }) {
  const scopes = useIntegrations((state) => state.scopes);
  const refresh = useIntegrations((state) => state.refresh);
  const projects = useApp((state) => state.projects);
  const grantable = useMemo(() => scopes.filter((scope) => scope.grantable), [scopes]);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>(["sessions:read", "events:read"]);
  const [everywhere, setEverywhere] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [expiry, setExpiry] = useState<number | null>(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const notify = useApp((state) => state.notify);

  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await api.tokens.create({
        name: name.trim(),
        scopes: chosen,
        resources: everywhere ? { kind: "all" } : { kind: "projects", ids: picked },
        expires_in_days: expiry,
      });
      setSecret(created.secret);
      await refresh();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not create the token.");
    } finally {
      setBusy(false);
    }
  };

  if (secret !== null) {
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(secret);
        notify("Copied the token.", "success");
      } catch {
        notify("Could not copy; select the token and copy it.", "error");
      }
    };
    return (
      <Dialog
        title="Copy your token now"
        description="Agent Bridge does not show it again."
        onClose={() => {
          setSecret(null);
          onClose();
        }}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              setSecret(null);
              onClose();
            }}
          >
            Done
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={secret}
              aria-label="Token"
              spellCheck={false}
              autoComplete="off"
              onFocus={(event) => event.currentTarget.select()}
              className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-canvas px-2.5 font-mono text-[12px] text-ink"
            />
            <Button size="sm" icon={<Copy size={13} />} onClick={() => void copy()}>
              Copy
            </Button>
          </div>
          <Callout tone="info">
            Give it to the program through its configuration or an environment variable, and send it as{" "}
            <Code>Authorization: Bearer …</Code>. Do not put it in a URL or a shared file.
          </Callout>
        </div>
      </Dialog>
    );
  }

  const valid = name.trim() !== "" && chosen.length > 0 && (everywhere || picked.length > 0);
  return (
    <Dialog
      title="Create an integration token"
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!valid}>
            Create token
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
          placeholder="Status bar, dashboard…"
          hint="Says which program uses the token."
          onChange={(event) => setName(event.target.value)}
        />
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-[13px] font-medium">What it can read</legend>
          {grantable.map((scope) => (
            <label key={scope.scope} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(scope.scope)}
                onChange={() => setChosen(toggle(chosen, scope.scope))}
                className="mt-1 accent-[var(--color-accent)]"
              />
              <span>
                <span className="font-mono text-[12px]">{scope.scope}</span>
                <span className="block text-xs text-ink-faint">{scope.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-[13px] font-medium">Which projects</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="reach"
              checked={everywhere}
              onChange={() => setEverywhere(true)}
              className="accent-[var(--color-accent)]"
            />
            All projects, including ones added later
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="reach"
              checked={!everywhere}
              onChange={() => setEverywhere(false)}
              className="accent-[var(--color-accent)]"
            />
            Only these projects
          </label>
          {!everywhere ? (
            <div className="ml-6 flex flex-col gap-1">
              {projects.length === 0 ? <p className="text-xs text-ink-faint">No project yet.</p> : null}
              {projects.map((project) => (
                <label key={project.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.includes(project.id)}
                    onChange={() => setPicked(toggle(picked, project.id))}
                    className="accent-[var(--color-accent)]"
                  />
                  {project.name}
                </label>
              ))}
            </div>
          ) : null}
        </fieldset>
        <FieldShell label="Expires after">
          {({ id }) => (
            <select
              id={id}
              value={expiry === null ? "never" : String(expiry)}
              onChange={(event) =>
                setExpiry(event.target.value === "never" ? null : Number(event.target.value))
              }
              className={selectClass}
            >
              {EXPIRY.map((option) => (
                <option key={option.label} value={option.days === null ? "never" : String(option.days)}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </FieldShell>
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}

function RevokeDialog({ token, onClose }: { token: IntegrationToken; onClose: () => void }) {
  const refresh = useIntegrations((state) => state.refresh);
  const notify = useApp((state) => state.notify);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    try {
      await api.tokens.revoke(token.id);
      await refresh();
      notify(`Revoked ${token.name}.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not revoke the token.");
      setBusy(false);
    }
  };
  return (
    <Dialog
      destructive
      title={`Revoke ${token.name}?`}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            Revoke
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">
        Programs using this token lose access at once, and their event streams close. This cannot be undone.
      </p>
      {error ? <Callout tone="error">{error}</Callout> : null}
    </Dialog>
  );
}
