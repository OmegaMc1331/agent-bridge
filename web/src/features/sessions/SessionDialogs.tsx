import { CircleCheck, CircleX, Settings2 } from "lucide-react";
import { useMemo, useState } from "react";

import { ApiError, api } from "../../api/client";
import type { Session } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code, FieldShell, TextField } from "../../components/Field";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import { branchLabel, worktreeLabel } from "../../stores/git";
import { selectClass } from "../git/GitDialogs";
import { useWorktreeList } from "../git/hooks";
import { deleteSession, restartSession, stopSession } from "./actions";

const CREATE_WORKTREE = "create";

export function NewSessionDialog({
  projectId,
  worktreeId = null,
  onClose,
}: {
  projectId: string | null;
  worktreeId?: string | null;
  onClose: () => void;
}) {
  const worktreesSupported = useApp((state) => state.status?.git.worktrees ?? false);
  const projects = useApp((state) => state.projects);
  const profiles = useApp((state) => state.profiles);
  const presets = useApp((state) => state.presets);
  const sortedProjects = useMemo(
    () => [...projects].sort((a, b) => a.name.localeCompare(b.name)),
    [projects],
  );
  const [project, setProject] = useState(() =>
    projectId && projects.some((candidate) => candidate.id === projectId)
      ? projectId
      : (sortedProjects[0]?.id ?? ""),
  );
  const [profile, setProfile] = useState(
    () =>
      profiles.find((candidate) => candidate.verified && candidate.availability.status === "available")?.id ??
      "",
  );
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = profiles.find((candidate) => candidate.id === profile);
  const preset = presets.find(
    (candidate) => candidate.id === chosen?.id && candidate.command === chosen.command,
  );
  const chosenProject = projects.find((candidate) => candidate.id === project);
  const list = useWorktreeList(worktreesSupported && project ? project : null);
  const worktrees = list.data?.worktrees ?? [];
  const [worktree, setWorktree] = useState<string>(worktreeId ?? "");
  const home = worktrees.find((candidate) => candidate.home);
  const selectedWorktree = worktrees.find((candidate) => candidate.id === worktree) ?? home;
  const worktreeProblem =
    selectedWorktree && selectedWorktree.state !== "available"
      ? "This working tree is not available. Choose another one."
      : null;

  const submit = async () => {
    if (!project || !chosen) return;
    setBusy(true);
    setError(null);
    try {
      const session = await api.sessions.create({
        project_id: project,
        profile_id: chosen.id,
        worktree_id: selectedWorktree?.id,
        name: name.trim() || undefined,
      });
      const app = useApp.getState();
      app.upsertSession(session);
      app.openSession(session.id);
      if (session.status === "failed")
        app.notify(session.error ?? "The agent could not be started.", "error");
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not start the session.");
    } finally {
      setBusy(false);
    }
  };

  if (projects.length === 0) {
    return (
      <Dialog
        title="New session"
        onClose={onClose}
        width="sm"
        footer={<Button onClick={onClose}>Close</Button>}
      >
        <p className="text-sm text-ink-muted">
          Import or clone a project first. Sessions always run inside a project.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="New session"
      description="Starts the agent in a new terminal, inside the folder you choose."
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
            disabled={
              !chosen ||
              !chosen.verified ||
              chosen.availability.status !== "available" ||
              !project ||
              Boolean(worktreeProblem)
            }
          >
            Start session
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FieldShell label="Project">
          {({ id }) => (
            <select
              id={id}
              value={project}
              onChange={(event) => {
                setProject(event.target.value);
                setWorktree("");
              }}
              className="h-8.5 rounded-md border border-line-strong bg-canvas px-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
            >
              {sortedProjects.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          )}
        </FieldShell>
        {chosenProject && !chosenProject.git.available ? (
          <Callout tone="warn">{chosenProject.git.error ?? "This project folder is not available."}</Callout>
        ) : null}
        {worktreesSupported && chosenProject && chosenProject.git.available ? (
          <FieldShell
            label="Working tree"
            hint={
              selectedWorktree ? (
                <span className="break-all font-mono">
                  {selectedWorktree.home ? chosenProject.path : selectedWorktree.path}
                </span>
              ) : list.loading ? (
                "Reading the working trees…"
              ) : (
                (list.error?.message ?? "The agent starts in the project folder.")
              )
            }
            error={worktreeProblem}
          >
            {({ id, describedBy }) => (
              <select
                id={id}
                aria-describedby={describedBy}
                value={selectedWorktree?.id ?? ""}
                onChange={(event) => {
                  if (event.target.value === CREATE_WORKTREE) {
                    onClose();
                    openDialog({ kind: "create-worktree", projectId: project, thenSession: true });
                    return;
                  }
                  setWorktree(event.target.value);
                }}
                className={selectClass}
              >
                {worktrees.length === 0 ? <option value="">Project folder</option> : null}
                {worktrees.map((candidate) => (
                  <option key={candidate.id} value={candidate.id} disabled={candidate.state !== "available"}>
                    {worktreeLabel(candidate)} — {branchLabel(candidate)}
                    {candidate.state !== "available" ? " (unavailable)" : ""}
                  </option>
                ))}
                {list.data?.repository ? (
                  <option value={CREATE_WORKTREE}>Create a new worktree…</option>
                ) : null}
              </select>
            )}
          </FieldShell>
        ) : null}

        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[13px] font-medium">Agent</legend>
          {profiles.length === 0 ? (
            <p className="text-sm text-ink-muted">No agents are configured.</p>
          ) : (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {profiles.map((candidate) => {
                const available = candidate.verified && candidate.availability.status === "available";
                const selected = candidate.id === profile;
                return (
                  <label
                    key={candidate.id}
                    className={`flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2 transition-colors ${
                      selected ? "border-accent/60 bg-accent/6" : "border-line-strong hover:border-ink-faint"
                    } ${available ? "" : "opacity-75"}`}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="agent"
                        value={candidate.id}
                        checked={selected}
                        onChange={() => setProfile(candidate.id)}
                        className="accent-[var(--color-accent)]"
                      />
                      <span className="flex-1 truncate text-sm font-medium">{candidate.name}</span>
                      {available ? (
                        <CircleCheck size={14} className="text-accent" aria-label="Available" />
                      ) : (
                        <CircleX size={14} className="text-ink-faint" aria-label="Not available" />
                      )}
                    </span>
                    <span className="truncate pl-5 font-mono text-[11px] text-ink-faint">
                      {[candidate.command, ...candidate.args].join(" ")}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>
        {chosen && !chosen.verified ? (
          <Callout tone="warn" title={`${chosen.name} has not been reviewed`}>
            It was imported from a file.{" "}
            <button
              type="button"
              className="text-accent underline-offset-2 hover:underline"
              onClick={() => openDialog({ kind: "review-profile", profile: chosen })}
            >
              Review what it runs
            </button>{" "}
            before starting a session with it.
          </Callout>
        ) : chosen && chosen.availability.status !== "available" ? (
          <Callout tone="warn" title={`${chosen.name} cannot be started`}>
            {preset && chosen.availability.status === "not_found" ? (
              <>
                <Code>{preset.command}</Code> was not found in PATH.{" "}
                <a
                  href={preset.homepage}
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent underline-offset-2 hover:underline"
                >
                  Install {preset.name}
                </a>
                , make sure it is on your PATH, then restart Agent Bridge — or{" "}
              </>
            ) : (
              <>
                {chosen.availability.message ?? `${chosen.command} was not found.`} Install it, make sure it
                is on your PATH, then restart Agent Bridge — or{" "}
              </>
            )}
            <button
              type="button"
              className="text-accent underline-offset-2 hover:underline"
              onClick={() => openDialog({ kind: "edit-profile", profile: chosen, preset: null })}
            >
              edit the agent
            </button>{" "}
            to point at the right executable.
          </Callout>
        ) : chosen?.availability.path ? (
          <p className="text-xs text-ink-faint">
            Runs <Code>{chosen.availability.path}</Code>
            {chosen.availability.kind === "batch" ? " through cmd.exe" : ""}.
          </p>
        ) : null}

        <TextField
          label="Session name (optional)"
          placeholder={chosen ? `${chosen.name} …` : "Session name"}
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="button"
          onClick={() => openDialog({ kind: "settings", tab: "agents" })}
          className="flex items-center gap-1.5 self-start text-xs text-ink-faint hover:text-ink"
        >
          <Settings2 size={13} />
          Manage agents
        </button>
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function RenameDialog({
  title,
  initial,
  onSave,
  onClose,
}: {
  title: string;
  initial: string;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("A name is required.");
      return;
    }
    setBusy(true);
    try {
      await onSave(trimmed);
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not rename.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      onSubmit={() => void submit()}
      width="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <TextField
        label="Name"
        value={name}
        autoFocus
        maxLength={80}
        error={error}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setName(event.target.value);
          setError(null);
        }}
      />
    </Dialog>
  );
}

export function StopSessionDialog({
  session,
  restart,
  onClose,
}: {
  session: Session;
  restart: boolean;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);
  const updatePreferences = useApp((state) => state.updatePreferences);
  const submit = async () => {
    setBusy(true);
    if (dontAsk) void updatePreferences({ confirm_before_stop: false });
    await (restart ? restartSession(session) : stopSession(session));
    setBusy(false);
    onClose();
  };
  return (
    <Dialog
      destructive
      title={restart ? `Restart ${session.name}?` : `Stop ${session.name}?`}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      width="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            {restart ? "Restart" : "Stop session"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-ink-muted">
        <p>
          {session.launch_configuration.profile_name} and every program it started in this terminal will be
          ended.
          {restart
            ? " A fresh process starts with the same configuration."
            : " The terminal history is kept."}
        </p>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={dontAsk}
            onChange={(event) => setDontAsk(event.target.checked)}
            className="accent-[var(--color-accent)]"
          />
          Don&apos;t ask again
        </label>
      </div>
    </Dialog>
  );
}

export function DeleteSessionDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      destructive
      title={`Delete ${session.name}?`}
      onClose={onClose}
      onSubmit={async () => {
        setBusy(true);
        await deleteSession(session);
        setBusy(false);
        onClose();
      }}
      width="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            Delete session
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">
        The session and its saved terminal history are removed from Agent Bridge. Files in the project are not
        affected.
      </p>
    </Dialog>
  );
}
