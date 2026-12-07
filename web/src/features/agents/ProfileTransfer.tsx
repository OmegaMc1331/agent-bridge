import { Download, FileUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ApiError, api } from "../../api/client";
import type {
  AgentProfile,
  ExportMode,
  ExportSelection,
  ExportedProfile,
  ImportPreview,
  PortableProfile,
} from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code } from "../../components/Field";
import { Spinner } from "../../components/Spinner";
import { selectClass } from "../settings/TerminalSettings";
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

type Sharing = "name" | "value" | "omit";

function hasFolder(program: string): boolean {
  return program.includes("/") || program.includes("\\");
}

/**
 * Shows the file exactly as it is saved. A portable export holds no argument
 * and no value; anything more is a choice made here, one field at a time.
 */
export function ExportProfileDialog({ profile, onClose }: { profile: AgentProfile; onClose: () => void }) {
  const [mode, setMode] = useState<ExportMode>("portable");
  const [args, setArgs] = useState<number[]>([]);
  const [sharing, setSharing] = useState<Record<string, Sharing>>({});
  const [programPath, setProgramPath] = useState(false);
  const [withoutAdapter, setWithoutAdapter] = useState(false);
  const [checkedFor, setCheckedFor] = useState<string | null>(null);
  const [result, setResult] = useState<{ key: string; exported?: ExportedProfile; error?: string } | null>(
    null,
  );
  const variables = Object.keys(profile.env);
  const selection: ExportSelection = {
    args,
    values: variables.filter((name) => sharing[name] === "value"),
    omit: variables.filter((name) => sharing[name] === "omit"),
    program_path: programPath,
    without_adapter: withoutAdapter,
  };
  const key = mode === "portable" ? "portable" : JSON.stringify(selection);
  // A file shown for an earlier choice is never the one saved.
  const exported = result?.key === key ? (result.exported ?? null) : null;
  const error = result?.key === key ? (result.error ?? null) : null;
  const checked = checkedFor === key;
  useEffect(() => {
    let current = true;
    const request =
      key === "portable"
        ? api.agents.exportProfile(profile.id)
        : api.agents.exportCustom(profile.id, JSON.parse(key) as ExportSelection);
    request
      .then((file) => {
        if (current) setResult({ key, exported: file });
      })
      .catch((failure: unknown) => {
        if (current)
          setResult({
            key,
            error: failure instanceof ApiError ? failure.message : "Could not export the profile.",
          });
      });
    return () => {
      current = false;
    };
  }, [profile.id, key]);
  const save = () => {
    if (!exported) return;
    const url = URL.createObjectURL(new Blob([exported.text], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName(profile.name);
    link.click();
    URL.revokeObjectURL(url);
    useApp.getState().notify(`Saved ${link.download}.`, "success");
    onClose();
  };
  const toggleArg = (index: number, on: boolean) =>
    setArgs((current) =>
      on ? [...current, index].sort((a, b) => a - b) : current.filter((item) => item !== index),
    );
  return (
    <Dialog
      title={`Export ${profile.name}`}
      description="A file to set up the same agent on another computer."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Download size={14} />}
            disabled={!exported || (mode === "custom" && !checked)}
            onClick={save}
          >
            Save file
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <fieldset className="flex flex-col gap-1.5 text-sm">
          <legend className="mb-1 text-xs font-medium text-ink-muted">What to share</legend>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name="export-mode"
              checked={mode === "portable"}
              onChange={() => setMode("portable")}
              className="mt-1 accent-[var(--color-accent)]"
            />
            <span>
              Portable
              <span className="block text-xs text-ink-faint">
                The program&apos;s name, the variable names and the adapter. No argument and no value.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name="export-mode"
              checked={mode === "custom"}
              onChange={() => setMode("custom")}
              className="mt-1 accent-[var(--color-accent)]"
            />
            <span>
              Custom
              <span className="block text-xs text-ink-faint">Pick each argument and value to share.</span>
            </span>
          </label>
        </fieldset>
        {mode === "custom" ? (
          <div className="flex flex-col gap-3 rounded-md border border-line p-3" data-testid="export-choices">
            {profile.args.length > 0 ? (
              <fieldset className="flex flex-col gap-1 text-sm">
                <legend className="mb-1 text-xs font-medium text-ink-muted">Arguments</legend>
                {profile.args.map((arg, index) => (
                  <label key={index} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={args.includes(index)}
                      onChange={(event) => toggleArg(index, event.target.checked)}
                      className="accent-[var(--color-accent)]"
                    />
                    <span className="min-w-0 break-all font-mono text-[12px]">{arg}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            {variables.length > 0 ? (
              <fieldset className="flex flex-col gap-1.5 text-sm">
                <legend className="mb-1 text-xs font-medium text-ink-muted">Variables</legend>
                {variables.map((name) => (
                  <div key={name} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 break-all font-mono text-[12px]">{name}</span>
                    <select
                      aria-label={`What to share of ${name}`}
                      className={selectClass}
                      value={sharing[name] ?? "name"}
                      onChange={(event) =>
                        setSharing((current) => ({ ...current, [name]: event.target.value as Sharing }))
                      }
                    >
                      <option value="name">Name only</option>
                      <option value="value">Name and value</option>
                      <option value="omit">Leave out</option>
                    </select>
                  </div>
                ))}
              </fieldset>
            ) : null}
            {hasFolder(profile.command) ? (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={programPath}
                  onChange={(event) => setProgramPath(event.target.checked)}
                  className="accent-[var(--color-accent)]"
                />
                Share the program&apos;s folder
              </label>
            ) : null}
            {profile.adapter ? (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={withoutAdapter}
                  onChange={(event) => setWithoutAdapter(event.target.checked)}
                  className="accent-[var(--color-accent)]"
                />
                Leave the adapter out
              </label>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <Callout tone="error">{error}</Callout>
        ) : !exported ? (
          <Spinner />
        ) : (
          <>
            <Warnings warnings={exported.warnings} />
            <pre
              className="max-h-72 overflow-auto rounded-md border border-line bg-canvas p-3 font-mono text-[12px] text-ink"
              aria-label="File contents"
              tabIndex={0}
            >
              {exported.text}
            </pre>
            {mode === "custom" ? (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => setCheckedFor(event.target.checked ? key : null)}
                  className="mt-1 accent-[var(--color-accent)]"
                />
                <span>
                  I checked the file above. Anyone who gets it can read the arguments and values I chose to
                  share.
                </span>
              </label>
            ) : null}
          </>
        )}
      </div>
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
      await api.agents.verify(profile.id, profile.updated_at);
      await refreshProfiles();
      notify(`${profile.name} can now start sessions.`, "success");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not save the review.");
      setBusy(false);
      if (failure instanceof ApiError && failure.code === "profile_changed") await refreshProfiles();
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
            {hasFolder(profile.command) && !/^([a-zA-Z]:)?[\\/]/.test(profile.command) ? (
              <span className="block text-xs text-ink-faint">
                A path inside the project folder: each session runs the file found there.
              </span>
            ) : null}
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
