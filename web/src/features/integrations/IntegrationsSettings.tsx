import { ChevronDown, ChevronRight, FileUp, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { IntegrationDetail, IntegrationStatus, IntegrationView } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { useApp } from "../../stores/app";
import { useIntegrations } from "../../stores/integrations";

const STATUS: Record<IntegrationStatus, { label: string; tone: string }> = {
  enabled: { label: "On", tone: "border-accent/40 text-accent" },
  disabled: { label: "Off", tone: "border-line-strong text-ink-muted" },
  available: { label: "Off", tone: "border-line-strong text-ink-muted" },
  experimental: { label: "Experimental, off", tone: "border-warn/40 text-warn" },
  incompatible: { label: "Incompatible", tone: "border-danger/40 text-danger" },
  error: { label: "Error", tone: "border-danger/40 text-danger" },
};

const MAX_MANIFEST = 64 * 1024;

export function StatusBadge({ status }: { status: IntegrationStatus }) {
  const { label, tone } = STATUS[status];
  return <span className={`shrink-0 rounded border px-1.5 py-px text-[11px] ${tone}`}>{label}</span>;
}

export function IntegrationsSettings() {
  const integrations = useIntegrations((state) => state.integrations);
  const loaded = useIntegrations((state) => state.loaded);
  const refresh = useIntegrations((state) => state.refresh);
  const report = useApp((state) => state.report);
  const notify = useApp((state) => state.notify);
  const [open, setOpen] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refresh().catch((error: unknown) => report(error, "Could not load the integrations."));
  }, [refresh, report]);

  const register = async (chosen: File | undefined) => {
    if (!chosen) return;
    if (chosen.size > MAX_MANIFEST) {
      notify("This file is too large to be a manifest.", "error");
      return;
    }
    let manifest: unknown;
    try {
      manifest = JSON.parse(await chosen.text());
    } catch {
      notify("This file is not a JSON manifest.", "error");
      return;
    }
    try {
      const added = await api.integrations.register(manifest);
      await refresh();
      setOpen(added.id);
      notify(`Registered ${added.name}. Review it, then turn it on.`, "success");
    } catch (error) {
      report(error, "Could not register the manifest.");
    }
  };

  const shown = integrations.filter((item) => item.type !== "profile_package");
  return (
    <div className="flex flex-col gap-4" data-testid="integrations-settings">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-ink-muted">
          Adapters report what an agent says it is doing, for the sessions Agent Bridge starts. Nothing is
          turned on until you turn it on.
        </p>
        <Button size="sm" icon={<FileUp size={14} />} onClick={() => file.current?.click()}>
          Add from manifest
        </Button>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="Manifest file"
          onChange={(event) => {
            void register(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {!loaded ? (
        <Spinner />
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {shown.map((item) => (
            <IntegrationRow
              key={item.id}
              item={item}
              open={open === item.id}
              onToggle={() => setOpen(open === item.id ? null : item.id)}
            />
          ))}
        </ul>
      )}
      <p className="text-xs leading-5 text-ink-faint">
        An adapter never approves anything for you and never changes your agent&apos;s own settings files. The
        state it reports is the agent&apos;s own account, shown as such.
      </p>
    </div>
  );
}

function IntegrationRow({
  item,
  open,
  onToggle,
}: {
  item: IntegrationView;
  open: boolean;
  onToggle: () => void;
}) {
  const panel = `integration-${item.id}`;
  return (
    <li data-testid="integration-row">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover/60"
      >
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{item.name}</span>
          <span className="block truncate text-[11px] text-ink-faint">
            {item.type === "external" ? "Registered from a manifest" : "Built in"}
            {item.tested_versions
              ? ` · tested with ${item.agent ?? ""} ${item.tested_versions}${item.tested_platforms ? ` on ${item.tested_platforms}` : ""}`
              : ""}
          </span>
        </span>
        <StatusBadge status={item.status} />
      </button>
      {open ? (
        <div id={panel} className="border-t border-line px-3 py-3">
          <IntegrationDetails id={item.id} />
        </div>
      ) : null}
    </li>
  );
}

function IntegrationDetails({ id }: { id: string }) {
  const integrations = useIntegrations((state) => state.integrations);
  const refresh = useIntegrations((state) => state.refresh);
  const report = useApp((state) => state.report);
  const notify = useApp((state) => state.notify);
  const [detail, setDetail] = useState<IntegrationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const version = integrations.find((item) => item.id === id)?.updated_at ?? 0;

  useEffect(() => {
    let current = true;
    api.integrations
      .get(id)
      .then((loaded) => {
        if (current) setDetail(loaded);
      })
      .catch((failure: unknown) => {
        if (current) setError(failure instanceof ApiError ? failure.message : "Could not load it.");
      });
    return () => {
      current = false;
    };
  }, [id, version]);

  if (error) return <Callout tone="error">{error}</Callout>;
  if (!detail) return <Spinner />;

  const turnOff = async () => {
    setBusy(true);
    try {
      const result = await api.integrations.disable(id);
      await refresh();
      const parts = [`${result.name} is off.`];
      if (result.ended_runs > 0) parts.push(`${result.ended_runs} running session(s) stopped reporting.`);
      if (result.kept_files.length > 0) {
        parts.push(`Kept ${result.kept_files.length} file(s) changed since Agent Bridge wrote them.`);
      }
      notify(parts.join(" "), "success");
    } catch (failure) {
      report(failure, "Could not turn it off.");
    } finally {
      setBusy(false);
    }
  };

  const builtIn = detail.type === "builtin_adapter";
  const supported = detail.capability_matrix.filter(
    (entry) => entry.supported && (entry.observed || !builtIn),
  );
  const declared = detail.capability_matrix.filter((entry) => entry.supported && !entry.observed && builtIn);
  const unsupported = detail.capability_matrix.filter((entry) => !entry.supported);
  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="integration-details">
      {detail.description ? <p className="text-sm text-ink-muted">{detail.description}</p> : null}
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2">
        <dt className="text-ink-faint">{builtIn ? "Seen reporting" : "Reports"}</dt>
        <dd className="flex flex-wrap gap-1">
          {supported.length === 0 ? <span className="text-ink-muted">Nothing yet</span> : null}
          {supported.map((entry) => (
            <span
              key={entry.event}
              title={entry.source}
              className="rounded border border-line px-1.5 py-px font-mono text-[11px]"
            >
              {entry.event}
            </span>
          ))}
        </dd>
        {declared.length > 0 ? (
          <>
            <dt className="text-ink-faint">Not yet seen</dt>
            <dd className="flex flex-wrap items-center gap-1">
              {declared.map((entry) => (
                <span
                  key={entry.event}
                  title={entry.source}
                  className="rounded border border-dashed border-line px-1.5 py-px font-mono text-[11px] text-ink-muted"
                >
                  {entry.event}
                </span>
              ))}
              <span className="text-ink-faint">
                — mapped, but no real agent has sent it in a qualification
              </span>
            </dd>
          </>
        ) : null}
        {detail.tested_versions ? (
          <>
            <dt className="text-ink-faint">Tested with</dt>
            <dd className="text-ink-muted">
              {detail.agent} {detail.tested_versions}
              {detail.tested_platforms ? ` on ${detail.tested_platforms}` : ""}
            </dd>
          </>
        ) : null}
        {unsupported.length > 0 ? (
          <>
            <dt className="text-ink-faint">Does not report</dt>
            <dd className="text-ink-faint">{unsupported.map((entry) => entry.event).join(", ")}</dd>
          </>
        ) : null}
        {detail.mechanism ? (
          <>
            <dt className="text-ink-faint">How it works</dt>
            <dd className="text-ink-muted">{detail.mechanism}</dd>
          </>
        ) : null}
        {detail.data_received ? (
          <>
            <dt className="text-ink-faint">What it receives</dt>
            <dd className="text-ink-muted">{detail.data_received}</dd>
          </>
        ) : null}
        {detail.data_sent ? (
          <>
            <dt className="text-ink-faint">What it sends</dt>
            <dd className="text-ink-muted">{detail.data_sent}</dd>
          </>
        ) : null}
        {detail.limitations ? (
          <>
            <dt className="text-ink-faint">Limitations</dt>
            <dd className="text-ink-muted">{detail.limitations}</dd>
          </>
        ) : null}
        <dt className="text-ink-faint">Permissions</dt>
        <dd className="text-ink-muted">
          {detail.requested_permissions.length === 0
            ? "None"
            : detail.requested_permissions.map((scope) => <Code key={scope}>{scope}</Code>)}
          {detail.requested_permissions.length > 0 ? " — for the run it reports on only" : ""}
        </dd>
        {detail.profiles.some((profile) => profile.uses_adapter) ? (
          <>
            <dt className="text-ink-faint">Used by</dt>
            <dd className="text-ink-muted">
              {detail.profiles
                .filter((profile) => profile.uses_adapter)
                .map((profile) => profile.name)
                .join(", ")}
            </dd>
          </>
        ) : null}
        {detail.disable_steps ? (
          <>
            <dt className="text-ink-faint">Turning it off</dt>
            <dd className="text-ink-muted">{detail.disable_steps}</dd>
          </>
        ) : null}
      </dl>
      {detail.last_error ? <Callout tone="error">{detail.last_error}</Callout> : null}
      {detail.conflicts.map((conflict) => (
        <Callout key={conflict} tone="warn" title="Cannot be turned on yet">
          {conflict}
        </Callout>
      ))}
      <div className="flex gap-2">
        {detail.enabled ? (
          <Button size="sm" busy={busy} onClick={() => void turnOff()}>
            Turn off
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={detail.conflicts.length > 0 || detail.status === "incompatible"}
            onClick={() => setConfirming(true)}
          >
            Turn on…
          </Button>
        )}
        {detail.type === "external" ? (
          <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setRemoving(true)}>
            Remove
          </Button>
        ) : null}
      </div>
      {confirming ? <EnableDialog detail={detail} onClose={() => setConfirming(false)} /> : null}
      {removing ? <RemoveDialog detail={detail} onClose={() => setRemoving(false)} /> : null}
    </div>
  );
}

function EnableDialog({ detail, onClose }: { detail: IntegrationDetail; onClose: () => void }) {
  const refresh = useIntegrations((state) => state.refresh);
  const notify = useApp((state) => state.notify);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const enabled = await api.integrations.enable(detail.id);
      await refresh();
      notify(`${enabled.name} is on. Choose it as the adapter of an agent profile to use it.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not turn it on.");
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Turn on ${detail.name}?`}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Turn on
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {detail.stability === "experimental" ? (
          <Callout tone="warn" title="Experimental">
            This adapter reports only part of what the agent does and has been tested less.
          </Callout>
        ) : null}
        {detail.changes.length > 0 ? (
          <div>
            <p className="mb-1 font-medium">What changes</p>
            <ul className="list-disc space-y-1 pl-5 text-ink-muted">
              {detail.changes.map((change) => (
                <li key={change} className="break-words">
                  {change}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-ink-muted">Agent Bridge writes no file for this adapter.</p>
        )}
        {detail.data_sent ? <p className="text-ink-muted">{detail.data_sent}</p> : null}
        <p className="text-ink-muted">
          It only applies to sessions of profiles that use it, started from now on. Your agent&apos;s own
          settings are not changed.
        </p>
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}

function RemoveDialog({ detail, onClose }: { detail: IntegrationDetail; onClose: () => void }) {
  const refresh = useIntegrations((state) => state.refresh);
  const notify = useApp((state) => state.notify);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    try {
      await api.integrations.remove(detail.id);
      await refresh();
      notify(`Removed ${detail.name}.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not remove it.");
      setBusy(false);
    }
  };
  return (
    <Dialog
      destructive
      title={`Remove ${detail.name}?`}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            Remove
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">
        Sessions using it stop reporting at once. Profiles that name it keep running without an adapter.
      </p>
      {error ? <Callout tone="error">{error}</Callout> : null}
    </Dialog>
  );
}
