import { useCallback, useMemo, useState } from "react";

import { ApiError, api } from "../../api/client";
import { type DirectoryListing, type Project, isActive } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code, TextField } from "../../components/Field";
import { useApp } from "../../stores/app";
import { DirectoryBrowser } from "./DirectoryBrowser";

function message(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function afterAdd(project: Project) {
  const app = useApp.getState();
  app.setProjectList([...app.projects.filter((candidate) => candidate.id !== project.id), project]);
  app.selectProject(project.id);
  if (app.workspace.collapsed_projects.includes(project.id)) app.toggleProject(project.id);
}

export function ImportProjectDialog({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const notify = useApp((state) => state.notify);

  const submit = async (target = path) => {
    if (!target.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const project = await api.projects.import(target.trim(), name.trim() || undefined);
      afterAdd(project);
      notify(`Imported ${project.name}.`, "success");
      onClose();
    } catch (failure) {
      setError({
        code: failure instanceof ApiError ? failure.code : "failed",
        message: message(failure, "Could not import this folder."),
      });
    } finally {
      setBusy(false);
    }
  };

  const onNavigate = useCallback((listing: DirectoryListing) => {
    setPath(listing.path);
    setError(null);
  }, []);

  return (
    <Dialog
      title="Import a local repository"
      description="Choose a folder that contains a Git repository. Agent Bridge never moves, modifies or deletes its files."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      width="lg"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!path}>
            Import this folder
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <DirectoryBrowser onNavigate={onNavigate} onChooseRepository={(target) => void submit(target)} />
        <div className="text-xs text-ink-muted">
          Selected: <Code>{path || "…"}</Code>
        </div>
        <TextField
          label="Display name (optional)"
          placeholder="Defaults to the folder name"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
        />
        {error ? (
          <Callout
            tone="error"
            title={error.code === "unsafe_repository" ? "Git does not trust this folder" : undefined}
          >
            {error.message}
            {error.code === "unsafe_repository" ? (
              <>
                {" "}
                If you own it, run <Code>git config --global --add safe.directory &lt;path&gt;</Code> and try
                again.
              </>
            ) : null}
          </Callout>
        ) : null}
      </div>
    </Dialog>
  );
}

function nameFromUrl(url: string): string {
  const trimmed = url.trim().replace(/[/\\]+$/, "");
  const last = trimmed.split(/[/:\\]/).pop() ?? "";
  return last.replace(/\.git$/i, "");
}

export function CloneProjectDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [parent, setParent] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notify = useApp((state) => state.notify);
  const suggested = useMemo(() => nameFromUrl(url), [url]);
  const target = folder.trim() || suggested;

  const onNavigate = useCallback((listing: DirectoryListing) => setParent(listing.path), []);

  const submit = async () => {
    if (!url.trim() || !parent) return;
    setBusy(true);
    setError(null);
    try {
      const project = await api.projects.clone(url.trim(), parent, folder.trim() || undefined);
      afterAdd(project);
      notify(`Cloned ${project.name}.`, "success");
      onClose();
    } catch (failure) {
      setError(message(failure, "The clone failed."));
    } finally {
      setBusy(false);
    }
  };

  const separator = parent.includes("\\") ? "\\" : "/";
  return (
    <Dialog
      title="Clone a repository"
      description="Agent Bridge runs git clone with your existing Git configuration. It does not store credentials."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      width="lg"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!url.trim() || !parent || !target}>
            {busy ? "Cloning…" : "Clone"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <TextField
          label="Repository URL"
          placeholder="https://github.com/owner/repository.git"
          value={url}
          mono
          autoFocus
          disabled={busy}
          onChange={(event) => setUrl(event.target.value)}
          hint="HTTPS, SSH (git@host:owner/repo.git) and ssh:// URLs are supported."
        />
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Clone into</span>
          <DirectoryBrowser onNavigate={onNavigate} />
        </div>
        <TextField
          label="Folder name"
          placeholder={suggested || "repository"}
          value={folder}
          disabled={busy}
          onChange={(event) => setFolder(event.target.value)}
          hint={
            target ? (
              <>
                The repository will be cloned to{" "}
                <Code>
                  {parent}
                  {parent.endsWith(separator) ? "" : separator}
                  {target}
                </Code>
              </>
            ) : undefined
          }
        />
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function RemoveProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const allSessions = useApp((state) => state.sessions);
  const sessions = useMemo(
    () => Object.values(allSessions).filter((session) => session.project_id === project.id),
    [allSessions, project.id],
  );
  const active = sessions.filter((session) => isActive(session.status)).length;
  const [stop, setStop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.projects.remove(project.id, stop);
      const app = useApp.getState();
      for (const session of sessions) app.removeSession(session.id);
      app.setProjectList(app.projects.filter((candidate) => candidate.id !== project.id));
      app.notify(`Removed ${project.name}. Its files are untouched.`, "success");
      onClose();
    } catch (failure) {
      setError(message(failure, "Could not remove the project."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      destructive
      title={`Remove ${project.name}?`}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      width="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy} disabled={active > 0 && !stop}>
            Remove project
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-ink-muted">
        <p>
          The folder <Code>{project.path}</Code> and everything in it stay on disk. Only Agent Bridge&apos;s
          record of the project is removed.
        </p>
        {sessions.length > 0 ? (
          <p>
            {sessions.length === 1 ? "Its session" : `Its ${sessions.length} sessions`} and terminal history
            will be deleted from Agent Bridge.
          </p>
        ) : null}
        {active > 0 ? (
          <label className="flex items-start gap-2.5 rounded-md border border-warn/30 bg-warn/8 p-2.5 text-ink">
            <input
              type="checkbox"
              checked={stop}
              onChange={(event) => setStop(event.target.checked)}
              className="mt-0.5 accent-[var(--color-accent)]"
            />
            <span>
              Stop the {active === 1 ? "running session" : `${active} running sessions`} first. Unsaved work
              in those agents may be lost.
            </span>
          </label>
        ) : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}
