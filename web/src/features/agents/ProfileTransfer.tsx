import { Download, FileUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { AgentProfile, ExportedProfile, ImportPreview, PortableProfile } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { useApp } from "../../stores/app";
import { useIntegrations } from "../../stores/integrations";

const MAX_PROFILE = 1024 * 1024;

function fileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${slug || "agent"}.agent-profile.json`;
}

function Warnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <Callout tone="warn" title="Check before you go on">
      <ul className="list-disc space-y-0.5 pl-4">
        {warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    </Callout>
  );
}

/** Shows what an export holds, secrets left out, before it is saved. */
export function ExportProfileDialog({ profile, onClose }: { profile: AgentProfile; onClose: () => void }) {
  const [exported, setExported] = useState<ExportedProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.agents
      .exportProfile(profile.id)
      .then(setExported)
      .catch((failure: unknown) =>
        setError(failure instanceof ApiError ? failure.message : "Could not export the profile."),
      );
  }, [profile.id]);
  const text = exported ? `${JSON.stringify(exported.profile, null, 2)}\n` : "";
  const save = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName(profile.name);
    link.click();
    URL.revokeObjectURL(url);
    useApp.getState().notify(`Saved ${link.download}.`, "success");
    onClose();
  };
  return (
    <Dialog
      title={`Export ${profile.name}`}
      description="A file to set up the same agent on another computer. Secret values are left out."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<Download size={14} />} disabled={!exported} onClick={save}>
            Save file
          </Button>
        </>
      }
    >
      {error ? (
        <Callout tone="error">{error}</Callout>
      ) : !exported ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-3">
          <Warnings warnings={exported.warnings} />
          <pre
            className="max-h-72 overflow-auto rounded-md border border-line bg-canvas p-3 font-mono text-[12px] text-ink"
            aria-label="File contents"
          >
            {text}
          </pre>
        </div>
      )}
    </Dialog>
  );
}

/** Reads a profile file, shows what it would run, and imports it unreviewed. */
export function ImportProfileDialog({ onClose }: { onClose: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [profile, setProfile] = useState<PortableProfile | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refreshProfiles = useApp((state) => state.refreshProfiles);
  const notify = useApp((state) => state.notify);

  const read = async (chosen: File | undefined) => {
    if (!chosen) return;
    setError(null);
    setPreview(null);
    if (chosen.size > MAX_PROFILE) {
      setError("This file is too large to be a profile.");
      return;
    }
    let parsed: PortableProfile;
    try {
      parsed = JSON.parse(await chosen.text()) as PortableProfile;
    } catch {
      setError("This file is not a profile file.");
      return;
    }
    try {
      setPreview(await api.agents.previewImport(parsed));
      setProfile(parsed);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "This profile cannot be imported.");
    }
  };

  const submit = async () => {
    if (!profile) return;
    setBusy(true);
    try {
      const imported = await api.agents.importProfile(profile);
      await refreshProfiles();
      notify(`Imported ${imported.name}. Review it before starting a session with it.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not import the profile.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Import an agent profile"
      description="Nothing runs now. The profile stays unusable until you review it."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!preview}>
            Import
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div>
          <Button icon={<FileUp size={14} />} onClick={() => file.current?.click()}>
            Choose a file
          </Button>
          <input
            ref={file}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Profile file"
            onChange={(event) => {
              void read(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
        {preview ? <ProfileSummary preview={preview} /> : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}

function ProfileSummary({ preview }: { preview: ImportPreview }) {
  return (
    <div className="flex flex-col gap-3" data-testid="import-preview">
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-ink-faint">Name</dt>
        <dd>{preview.name}</dd>
        <dt className="text-ink-faint">Program</dt>
        <dd className="min-w-0 break-all">
          <Code>{preview.program}</Code>
          <span className="block text-xs text-ink-faint">
            {preview.resolved_program ? `Found at ${preview.resolved_program}` : "Not found on this computer"}
          </span>
        </dd>
        <dt className="text-ink-faint">Arguments</dt>
        <dd className="min-w-0 break-all font-mono text-[12px]">
          {preview.args.length === 0 ? (
            <span className="font-sans text-ink-faint">None</span>
          ) : (
            preview.args.join(" ")
          )}
        </dd>
        <dt className="text-ink-faint">Variables</dt>
        <dd className="text-xs">
          {preview.environment.length === 0 ? (
            <span className="text-ink-faint">None</span>
          ) : (
            preview.environment.join(", ")
          )}
        </dd>
        {preview.values_to_set.length > 0 ? (
          <>
            <dt className="text-ink-faint">To fill in</dt>
            <dd className="text-xs">{preview.values_to_set.join(", ")}</dd>
          </>
        ) : null}
        <dt className="text-ink-faint">Adapter</dt>
        <dd className="text-xs">{preview.adapter ?? <span className="text-ink-faint">None</span>}</dd>
      </dl>
      <Warnings warnings={preview.warnings} />
    </div>
  );
}

/** An imported profile starts nothing until someone has looked at what it runs. */
export function ReviewProfileDialog({ profile, onClose }: { profile: AgentProfile; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshProfiles = useApp((state) => state.refreshProfiles);
  const notify = useApp((state) => state.notify);
  const integrations = useIntegrations((state) => state.integrations);
  const adapter = profile.adapter
    ? (integrations.find((item) => item.id === profile.adapter)?.name ?? profile.adapter)
    : null;
  const variables = Object.keys(profile.env);
  const submit = async () => {
    setBusy(true);
    try {
      await api.agents.verify(profile.id);
      await refreshProfiles();
      notify(`${profile.name} can now start sessions.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not save the review.");
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Review ${profile.name}`}
      description="This profile was imported from a file. Check what it runs before you allow it."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Not now
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Allow this profile
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-ink-faint">Runs</dt>
          <dd className="min-w-0 break-all">
            <Code>{profile.availability.path ?? profile.command}</Code>
          </dd>
          <dt className="text-ink-faint">Arguments</dt>
          <dd className="min-w-0 break-all font-mono text-[12px]">
            {profile.args.length === 0 ? (
              <span className="font-sans text-ink-faint">None</span>
            ) : (
              profile.args.join(" ")
            )}
          </dd>
          <dt className="text-ink-faint">Variables</dt>
          <dd className="text-xs">
            {variables.length === 0 ? <span className="text-ink-faint">None</span> : variables.join(", ")}
          </dd>
          <dt className="text-ink-faint">Adapter</dt>
          <dd className="text-xs">{adapter ?? <span className="text-ink-faint">None</span>}</dd>
        </dl>
        {profile.availability.status !== "available" ? (
          <Callout tone="warn">{profile.availability.message ?? `${profile.command} was not found.`}</Callout>
        ) : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}
