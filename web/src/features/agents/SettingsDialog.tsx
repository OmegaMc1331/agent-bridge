import {
  CircleCheck,
  CircleX,
  Download,
  FileUp,
  LogOut,
  Pencil,
  Plus,
  ShieldQuestion,
  Trash2,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { api } from "../../api/client";
import { storeToken } from "../../api/auth";
import { Button, IconButton } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Code } from "../../components/Field";
import { useApp } from "../../stores/app";
import { type SettingsTab, openDialog, useDialogs } from "../../stores/dialogs";
import { useIntegrations } from "../../stores/integrations";
import { IntegrationsSettings } from "../integrations/IntegrationsSettings";
import { TokensSettings } from "../integrations/TokensSettings";
import { GitSettings } from "../settings/GitSettings";
import { ShortcutSettings } from "../settings/ShortcutSettings";
import { SupervisionSettings } from "../settings/SupervisionSettings";
import { TerminalSettings } from "../settings/TerminalSettings";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "agents", label: "Agents" },
  { id: "integrations", label: "Integrations" },
  { id: "tokens", label: "API tokens" },
  { id: "git", label: "Git" },
  { id: "supervision", label: "Supervision" },
  { id: "about", label: "About" },
];

export function SettingsDialog({ tab: initial, onClose }: { tab: SettingsTab; onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>(initial);
  return (
    <Dialog title="Settings" onClose={onClose} width="lg" footer={<Button onClick={onClose}>Done</Button>}>
      <div className="-my-4 flex h-[min(37rem,calc(85vh-9rem))] gap-5">
        <nav aria-label="Settings sections" className="flex w-32 shrink-0 flex-col gap-0.5 py-4">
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
        <div className="-mr-5 min-w-0 flex-1 overflow-y-auto py-4 pr-5">
          {tab === "terminal" ? (
            <TerminalSettings />
          ) : tab === "shortcuts" ? (
            <ShortcutSettings />
          ) : tab === "agents" ? (
            <AgentSettings />
          ) : tab === "integrations" ? (
            <IntegrationsSettings />
          ) : tab === "tokens" ? (
            <TokensSettings />
          ) : tab === "git" ? (
            <GitSettings />
          ) : tab === "supervision" ? (
            <SupervisionSettings />
          ) : (
            <About />
          )}
        </div>
      </div>
    </Dialog>
  );
}

function AgentSettings() {
  const profiles = useApp((state) => state.profiles);
  const presets = useApp((state) => state.presets);
  const missing = presets.filter((preset) => !profiles.some((profile) => profile.id === preset.id));
  const sorted = [...profiles].sort((a, b) => a.created_at - b.created_at);
  const integrations = useIntegrations((state) => state.integrations);
  const integrationsLoaded = useIntegrations((state) => state.loaded);
  const refreshIntegrations = useIntegrations((state) => state.refresh);
  useEffect(() => {
    if (!integrationsLoaded) void refreshIntegrations().catch(() => undefined);
  }, [integrationsLoaded, refreshIntegrations]);
  const adapterName = (id: string) => integrations.find((item) => item.id === id)?.name ?? id;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-ink-muted">Agents you can start in a session.</p>
        <span className="flex gap-2">
          <Button
            size="sm"
            icon={<FileUp size={14} />}
            onClick={() => openDialog({ kind: "import-profile" })}
          >
            Import
          </Button>
          <Button
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => openDialog({ kind: "edit-profile", profile: null, preset: null })}
          >
            Add agent
          </Button>
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {sorted.map((profile) => (
          <li key={profile.id} className="flex items-center gap-3 px-3 py-2.5" data-testid="agent-row">
            {!profile.verified ? (
              <ShieldQuestion size={15} className="shrink-0 text-warn" aria-label="Not reviewed" />
            ) : profile.availability.status === "available" ? (
              <CircleCheck size={15} className="shrink-0 text-accent" aria-label="Available" />
            ) : (
              <CircleX size={15} className="shrink-0 text-ink-faint" aria-label="Not found" />
            )}
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-sm font-medium">
                <span className="truncate">{profile.name}</span>
                {profile.adapter ? (
                  <span className="shrink-0 rounded border border-line px-1.5 py-px text-[11px] font-normal text-ink-faint">
                    {adapterName(profile.adapter)}
                  </span>
                ) : null}
              </p>
              <p className="truncate font-mono text-[11px] text-ink-faint">
                {profile.availability.status === "available"
                  ? profile.availability.path
                  : (profile.availability.message ?? `${profile.command} not found`)}
              </p>
            </div>
            {!profile.verified ? (
              <Button size="sm" onClick={() => openDialog({ kind: "review-profile", profile })}>
                Review
              </Button>
            ) : null}
            <IconButton
              label={`Export ${profile.name}`}
              onClick={() => openDialog({ kind: "export-profile", profile })}
            >
              <Download size={14} />
            </IconButton>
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
          <p className="mb-2 text-xs text-ink-faint">Built-in agents not in your list:</p>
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
