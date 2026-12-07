import { FolderGit2, GitBranch } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";

import { ApiError, api } from "../../api/client";
import {
  type CreateMode,
  type RemovalCheck,
  type Session,
  type CreateWorktreeInput,
  type Worktree,
  type WorktreePlan,
  isActive,
} from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout, Code, FieldShell, TextField } from "../../components/Field";
import { useApp } from "../../stores/app";
import { openDialog } from "../../stores/dialogs";
import {
  type Failure,
  OperationFailed,
  branchLabel,
  failureOf,
  startOperation,
  useGit,
  worktreeLabel,
} from "../../stores/git";
import { changedFiles } from "./format";
import { useBranches, useLoad, useWorktreeList, useWorktreeStatus } from "./hooks";

export const selectClass =
  "h-8.5 w-full rounded-md border border-line-strong bg-canvas px-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60";

export function sessionsInWorktree(sessions: Record<string, Session>, worktree: Worktree): Session[] {
  return Object.values(sessions).filter(
    (session) =>
      session.worktree_id === worktree.id ||
      (worktree.home && session.worktree_id === null && session.project_id === worktree.project_id),
  );
}

export function WorktreeIdentity({ worktree }: { worktree: Worktree }) {
  return (
    <div
      className="flex flex-col gap-0.5 rounded-lg border border-line-strong bg-canvas px-3 py-2"
      data-testid="worktree-identity"
    >
      <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
        <FolderGit2 size={14} className="text-ink-faint" />
        {worktreeLabel(worktree)}
        <span className="flex items-center gap-1 text-xs font-normal text-ink-faint">
          <GitBranch size={11} />
          {branchLabel(worktree)}
        </span>
      </span>
      <span className="break-all font-mono text-[11px] text-ink-faint">{worktree.path}</span>
    </div>
  );
}

function operationError(error: unknown, fallback: string): Failure {
  if (error instanceof OperationFailed) return { code: error.code, message: error.message };
  return failureOf(error, fallback);
}

const BRANCH_CODES = new Set(["invalid_branch", "branch_exists", "branch_in_use"]);
const START_CODES = new Set(["unknown_reference", "invalid_reference"]);
const PATH_CODES = new Set(["unsafe_destination", "not_a_worktree"]);

export function CreateWorktreeDialog({
  projectId,
  mode: initialMode = "new_branch",
  branch: initialBranch = "",
  start: initialStart,
  thenSession = false,
  onClose,
}: {
  projectId: string;
  mode?: CreateMode;
  branch?: string;
  start?: string;
  thenSession?: boolean;
  onClose: () => void;
}) {
  const project = useApp((state) => state.projects.find((candidate) => candidate.id === projectId));
  const list = useWorktreeList(projectId);
  const repositoryId = list.data?.repository?.id ?? null;
  const branches = useBranches(repositoryId);
  const home = list.data?.worktrees.find((worktree) => worktree.home);
  const [mode, setMode] = useState<CreateMode>(initialMode);
  const [branch, setBranch] = useState(initialBranch);
  const [start, setStart] = useState(initialStart ?? "");
  const [custom, setCustom] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const listId = useId();

  const free = useMemo(
    () =>
      (branches.data?.references ?? []).filter(
        (reference) =>
          reference.kind === "branch" && reference.worktree === null && reference.worktree_id === null,
      ),
    [branches.data],
  );
  const references = branches.data?.references ?? [];
  const defaultStart = home?.branch ?? home?.head ?? "HEAD";
  const effectiveStart = start.trim() || defaultStart;
  const ready =
    (mode === "new_branch" && branch.trim() !== "") ||
    (mode === "existing_branch" && branch !== "") ||
    mode === "detached";

  const wanted = ready && !(custom && path.trim() === "");
  const planInput = wanted
    ? {
        mode,
        branch: mode === "detached" ? undefined : branch.trim(),
        start: mode === "existing_branch" ? undefined : effectiveStart,
        path: custom ? path.trim() : undefined,
      }
    : null;
  const planKey = planInput ? JSON.stringify([projectId, planInput]) : "";
  const [planned, setPlanned] = useState<{
    key: string;
    plan: WorktreePlan | null;
    error: Failure | null;
  } | null>(null);
  const current = planned !== null && planned.key === planKey ? planned : null;
  const plan = current?.plan ?? null;
  const planError = current?.error ?? null;
  const planning = planKey !== "" && current === null;

  useEffect(() => {
    if (!planKey) return;
    const [target, input] = JSON.parse(planKey) as [string, CreateWorktreeInput];
    let cancelled = false;
    const timer = setTimeout(() => {
      api.git.plan(target, input).then(
        (result) => {
          if (!cancelled) setPlanned({ key: planKey, plan: result, error: null });
        },
        (failure: unknown) => {
          if (!cancelled)
            setPlanned({
              key: planKey,
              plan: null,
              error: failureOf(failure, "Could not check the working tree."),
            });
        },
      );
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [planKey]);

  const submit = async () => {
    if (!plan || busy) return;
    setBusy(true);
    setError(null);
    try {
      const operation = await startOperation((operationId) =>
        api.git.create(projectId, {
          operation_id: operationId,
          mode: plan.mode,
          branch: plan.branch ?? undefined,
          start: plan.mode === "existing_branch" ? undefined : plan.start_oid,
          path: plan.path,
        }),
      );
      if (operation.state !== "succeeded") throw new OperationFailed(operation);
      await useGit.getState().loadWorktrees(projectId);
      useApp.getState().notify(`Working tree created at ${plan.path}.`, "success");
      onClose();
      if (thenSession && operation.worktree_id)
        openDialog({ kind: "new-session", projectId, worktreeId: operation.worktree_id });
    } catch (failure) {
      setError(operationError(failure, "Could not create the working tree."));
    } finally {
      setBusy(false);
    }
  };

  const fieldError = (codes: Set<string>) =>
    planError && codes.has(planError.code) ? planError.message : null;
  const general =
    planError &&
    !BRANCH_CODES.has(planError.code) &&
    !START_CODES.has(planError.code) &&
    !PATH_CODES.has(planError.code)
      ? planError
      : null;

  const modes: { value: CreateMode; label: string; hint: string }[] = [
    { value: "new_branch", label: "New branch", hint: "Create a branch and check it out in a new folder." },
    {
      value: "existing_branch",
      label: "Existing branch",
      hint: "Check out a branch no other working tree uses.",
    },
    { value: "detached", label: "Detached HEAD", hint: "Check out a commit without a branch." },
  ];

  return (
    <Dialog
      title="New working tree"
      description={
        <>
          A separate folder of <span className="text-ink">{project?.name ?? "this project"}</span> where an
          agent can work on its own branch. Nothing is fetched from remotes.
        </>
      }
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!plan || planning || busy}>
            Create working tree
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {list.error ? <Callout tone="error">{list.error.message}</Callout> : null}
        <fieldset className="flex flex-col gap-1.5" disabled={busy}>
          <legend className="mb-1.5 text-[13px] font-medium">Checkout</legend>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {modes.map((option) => (
              <label
                key={option.value}
                className={`flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2 ${
                  mode === option.value
                    ? "border-accent/60 bg-accent/6"
                    : "border-line-strong hover:border-ink-faint"
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="radio"
                    name="worktree-mode"
                    value={option.value}
                    checked={mode === option.value}
                    onChange={() => {
                      setMode(option.value);
                      setBranch("");
                    }}
                    className="accent-[var(--color-accent)]"
                  />
                  {option.label}
                </span>
                <span className="pl-5 text-[11px] leading-4 text-ink-faint">{option.hint}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {mode === "new_branch" ? (
          <TextField
            label="Branch name"
            placeholder="feature/api"
            mono
            value={branch}
            maxLength={250}
            disabled={busy}
            autoFocus
            onChange={(event) => setBranch(event.target.value)}
            error={fieldError(BRANCH_CODES)}
          />
        ) : mode === "existing_branch" ? (
          <FieldShell
            label="Branch"
            error={fieldError(BRANCH_CODES)}
            hint={
              branches.loading && !branches.data
                ? "Reading branches…"
                : "Branches already checked out elsewhere are not listed."
            }
          >
            {({ id, describedBy }) => (
              <select
                id={id}
                aria-describedby={describedBy}
                value={branch}
                disabled={busy}
                onChange={(event) => setBranch(event.target.value)}
                className={selectClass}
              >
                <option value="">Choose a branch</option>
                {free.map((reference) => (
                  <option key={reference.name} value={reference.short}>
                    {reference.short}
                  </option>
                ))}
              </select>
            )}
          </FieldShell>
        ) : null}

        {mode !== "existing_branch" ? (
          <>
            <TextField
              label={mode === "detached" ? "Commit or reference" : "Start from"}
              placeholder={defaultStart}
              mono
              list={listId}
              value={start}
              maxLength={250}
              disabled={busy}
              onChange={(event) => setStart(event.target.value)}
              error={fieldError(START_CODES)}
              hint={
                plan ? (
                  <>
                    Resolves to <Code>{plan.start_oid.slice(0, 12)}</Code> in the local repository.
                  </>
                ) : (
                  "A local branch, tag, remote-tracking branch or commit."
                )
              }
            />
            <datalist id={listId}>
              {references.map((reference) => (
                <option key={reference.name} value={reference.short} />
              ))}
            </datalist>
          </>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Location</span>
          {custom ? (
            <TextField
              label="Folder"
              placeholder="An absolute path to a folder that does not exist yet"
              mono
              value={path}
              disabled={busy}
              onChange={(event) => setPath(event.target.value)}
              error={fieldError(PATH_CODES)}
            />
          ) : (
            <p
              className="break-all rounded-md border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink-muted"
              data-testid="planned-path"
            >
              {plan ? plan.path : planning ? "Checking…" : "Fill in the fields above."}
            </p>
          )}
          {!custom && fieldError(PATH_CODES) ? (
            <p className="text-xs text-danger" role="alert">
              {fieldError(PATH_CODES)}
            </p>
          ) : null}
          <button
            type="button"
            disabled={busy}
            className="self-start text-xs text-ink-faint hover:text-ink"
            onClick={() => {
              setCustom((value) => !value);
              if (!custom && plan) setPath(plan.path);
            }}
          >
            {custom ? "Use the default location" : "Choose another folder"}
          </button>
        </div>

        {general ? <Callout tone="error">{general.message}</Callout> : null}
        {busy ? (
          <p className="text-xs text-ink-faint" role="status">
            Creating the working tree. Git runs the repository’s checkout hooks, if it has any.
          </p>
        ) : null}
        {error ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function ImportWorktreeDialog({
  projectId,
  path: initialPath = "",
  onClose,
}: {
  projectId: string;
  path?: string;
  onClose: () => void;
}) {
  const list = useWorktreeList(projectId);
  const candidates = (list.data?.discovered ?? []).filter(
    (entry) => entry.exists && entry.project_id === null,
  );
  const [path, setPath] = useState(initialPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  const submit = async () => {
    if (!path.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const worktree = await api.git.import(projectId, path.trim());
      await useGit.getState().loadWorktrees(projectId);
      useApp
        .getState()
        .notify(`${worktreeLabel(worktree)} is now tracked. Its files were not changed.`, "success");
      onClose();
    } catch (failure) {
      setError(failureOf(failure, "Could not import the working tree."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Import working tree"
      description="Track a working tree that already exists for this repository. Nothing on disk is changed."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!path.trim()}>
            Import
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {candidates.length > 0 ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-[13px] font-medium">Found by Git</legend>
            {candidates.map((entry) => (
              <label
                key={entry.path}
                className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ${
                  path === entry.path
                    ? "border-accent/60 bg-accent/6"
                    : "border-line-strong hover:border-ink-faint"
                }`}
              >
                <input
                  type="radio"
                  name="discovered"
                  checked={path === entry.path}
                  onChange={() => setPath(entry.path)}
                  className="mt-1 accent-[var(--color-accent)]"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm">
                    {entry.branch ?? `detached at ${(entry.head ?? "").slice(0, 7)}`}
                  </span>
                  <span className="break-all font-mono text-[11px] text-ink-faint">{entry.path}</span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : list.data ? (
          <p className="text-sm text-ink-muted">Git lists no other working tree for this repository.</p>
        ) : null}
        <TextField
          label="Folder"
          mono
          placeholder="Path of a working tree of this repository"
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        {error ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function RemoveWorktreeDialog({ worktree, onClose }: { worktree: Worktree; onClose: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setError] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const checked = useLoad<RemovalCheck>(() => api.git.removal(worktree.id), [worktree.id], attempt);
  const check = checked.data;
  const checking = checked.loading;
  const error = failed ?? checked.error;

  const submit = async () => {
    if (!check?.allowed || !confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const operation = await startOperation((operationId) =>
        api.git.remove(worktree.id, { operation_id: operationId, path: check.path, head: check.head }),
      );
      if (operation.state !== "succeeded") throw new OperationFailed(operation);
      await useGit.getState().loadWorktrees(worktree.project_id);
      useApp
        .getState()
        .notify(
          `${worktreeLabel(worktree)} was removed.${check.branch ? ` The branch ${check.branch} was kept.` : ""}`,
          "success",
        );
      onClose();
    } catch (failure) {
      const reason = operationError(failure, "Could not remove the working tree.");
      setError(
        reason.code === "operation_conflict"
          ? {
              ...reason,
              message: "The working tree changed after it was checked. It was checked again below.",
            }
          : reason,
      );
      setConfirmed(false);
      setAttempt((value) => value + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      destructive
      title="Remove working tree"
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          {check && !check.allowed && check.forgettable ? (
            <Button
              onClick={() => {
                onClose();
                openDialog({ kind: "forget-worktree", worktree });
              }}
            >
              Forget instead
            </Button>
          ) : null}
          {check && !check.allowed ? (
            <Button onClick={() => setAttempt((value) => value + 1)} disabled={checking}>
              Check again
            </Button>
          ) : null}
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="danger"
            busy={busy}
            disabled={!check?.allowed || !confirmed || checking}
          >
            Remove folder
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <WorktreeIdentity worktree={worktree} />
        {checking && !check ? (
          <p className="text-sm text-ink-muted" role="status">
            Checking the working tree…
          </p>
        ) : null}
        {check && !check.allowed ? (
          <Callout tone="warn" title="This working tree cannot be removed">
            <ul className="flex list-disc flex-col gap-1 pl-4" data-testid="removal-blockers">
              {check.blockers.map((blocker) => (
                <li key={blocker.code} data-code={blocker.code}>
                  {blocker.message}
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {check?.allowed ? (
          <>
            <p className="text-sm text-ink-muted">
              Git deletes the folder <Code>{check.path}</Code> with <Code>git worktree remove</Code>. The
              working tree is clean: no changes, untracked or ignored files, and every commit is reachable
              from a branch or tag.
            </p>
            <p className="text-sm text-ink-muted">
              {check.branch ? (
                <>
                  The branch <Code>{check.branch}</Code> is kept.{" "}
                </>
              ) : null}
              Sessions that ran here keep their history.
            </p>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                className="accent-[var(--color-danger)]"
              />
              Delete this folder
            </label>
          </>
        ) : null}
        {error ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function ForgetWorktreeDialog({ worktree, onClose }: { worktree: Worktree; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.git.forget(worktree.id);
      await useGit.getState().loadWorktrees(worktree.project_id);
      useApp
        .getState()
        .notify(`${worktreeLabel(worktree)} is no longer tracked. Its folder was left in place.`, "success");
      onClose();
    } catch (failure) {
      setError(failureOf(failure, "Could not forget the working tree."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Forget working tree"
      width="sm"
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Forget
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <WorktreeIdentity worktree={worktree} />
        <p className="text-sm text-ink-muted">
          Agent Bridge stops tracking this working tree. Its folder, its files and Git’s own records are not
          touched, and sessions that ran there keep their history.
        </p>
        {error ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function SwitchBranchDialog({
  worktree,
  branch: initial = "",
  onClose,
}: {
  worktree: Worktree;
  branch?: string;
  onClose: () => void;
}) {
  const sessions = useApp((state) => state.sessions);
  const branches = useBranches(worktree.repository_id);
  const status = useWorktreeStatus(worktree.id);
  const [branch, setBranch] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const active = sessionsInWorktree(sessions, worktree).filter((session) => isActive(session.status));
  const dirty = status.data ? changedFiles(status.data) : 0;
  const free = (branches.data?.references ?? []).filter(
    (reference) =>
      reference.kind === "branch" && reference.worktree === null && reference.worktree_id === null,
  );
  let blocked: ReactNode = null;
  if (active.length > 0)
    blocked = `${active.length === 1 ? "A session is" : `${active.length} sessions are`} running in this working tree. Stop ${active.length === 1 ? "it" : "them"} first.`;
  else if (dirty > 0)
    blocked = `This working tree has ${dirty === 1 ? "1 changed file" : `${dirty} changed files`}. Commit or clean them in a terminal first.`;
  else if (worktree.state !== "available") blocked = "This working tree is not available.";

  const submit = async () => {
    if (!branch || blocked || busy) return;
    setBusy(true);
    setError(null);
    try {
      const operation = await startOperation((operationId) =>
        api.git.switchBranch(worktree.id, branch, operationId),
      );
      if (operation.state !== "succeeded") throw new OperationFailed(operation);
      await useGit.getState().loadWorktrees(worktree.project_id);
      useApp.getState().notify(`${worktreeLabel(worktree)} is now on ${branch}.`, "success");
      onClose();
    } catch (failure) {
      setError(operationError(failure, "Could not switch the branch."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Switch branch"
      width="sm"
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
            disabled={!branch || Boolean(blocked) || (status.loading && !status.data)}
          >
            Switch
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <WorktreeIdentity worktree={worktree} />
        <FieldShell label="Branch" hint="Only branches that no working tree has checked out are listed.">
          {({ id, describedBy }) => (
            <select
              id={id}
              aria-describedby={describedBy}
              value={branch}
              disabled={busy}
              onChange={(event) => setBranch(event.target.value)}
              className={selectClass}
            >
              <option value="">Choose a branch</option>
              {free.map((reference) => (
                <option key={reference.name} value={reference.short}>
                  {reference.short}
                </option>
              ))}
            </select>
          )}
        </FieldShell>
        <p className="text-xs text-ink-faint">
          Uses <Code>git checkout</Code> without forcing. Nothing is stashed, merged or rebased.
        </p>
        {blocked ? <Callout tone="warn">{blocked}</Callout> : null}
        {error ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function CreateBranchDialog({
  projectId,
  repositoryId,
  start: initialStart = "HEAD",
  onClose,
}: {
  projectId: string;
  repositoryId: string;
  start?: string;
  onClose: () => void;
}) {
  const branches = useBranches(repositoryId);
  const [name, setName] = useState("");
  const [start, setStart] = useState(initialStart);
  const [withWorktree, setWithWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const listId = useId();

  const submit = async () => {
    if (!name.trim() || !start.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.git.createBranch(repositoryId, name.trim(), start.trim());
      await useGit.getState().loadBranches(repositoryId);
      useApp.getState().notify(`Branch ${name.trim()} created. No working tree was changed.`, "success");
      onClose();
      if (withWorktree)
        openDialog({ kind: "create-worktree", projectId, mode: "existing_branch", branch: name.trim() });
    } catch (failure) {
      setError(failureOf(failure, "Could not create the branch."));
    } finally {
      setBusy(false);
    }
  };

  const nameError = error && BRANCH_CODES.has(error.code) ? error.message : null;
  const startError = error && START_CODES.has(error.code) ? error.message : null;

  return (
    <Dialog
      title="Create branch"
      width="sm"
      description="Creates a local branch. No working tree is switched to it."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !start.trim()}>
            Create branch
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <TextField
          label="Branch name"
          placeholder="feature/ui"
          mono
          autoFocus
          value={name}
          maxLength={250}
          onChange={(event) => setName(event.target.value)}
          error={nameError}
        />
        <TextField
          label="Start from"
          mono
          list={listId}
          value={start}
          maxLength={250}
          onChange={(event) => setStart(event.target.value)}
          error={startError}
        />
        <datalist id={listId}>
          {(branches.data?.references ?? []).map((reference) => (
            <option key={reference.name} value={reference.short} />
          ))}
        </datalist>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={withWorktree}
            onChange={(event) => setWithWorktree(event.target.checked)}
            className="accent-[var(--color-accent)]"
          />
          Then create a working tree for it
        </label>
        {error && !nameError && !startError ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function RelocateWorktreeDialog({ worktree, onClose }: { worktree: Worktree; onClose: () => void }) {
  const [path, setPath] = useState(worktree.moved_to ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const submit = async () => {
    if (!path.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.git.relocate(worktree.id, path.trim());
      await useGit.getState().loadWorktrees(worktree.project_id);
      useApp.getState().notify(`${worktreeLabel(worktree)} now points to ${path.trim()}.`, "success");
      onClose();
    } catch (failure) {
      setError(failureOf(failure, "Could not update the location."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Locate working tree"
      width="sm"
      description="Point Agent Bridge to the folder this working tree was moved to. Git must still list it."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!path.trim()}>
            Update location
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <WorktreeIdentity worktree={worktree} />
        <TextField label="New folder" mono value={path} onChange={(event) => setPath(event.target.value)} />
        {error ? <Callout tone="error">{error.message}</Callout> : null}
      </div>
    </Dialog>
  );
}

export function RestartInWorktreeDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const list = useWorktreeList(session.project_id);
  const live = useApp((state) => state.sessions[session.id] ?? session);
  const available = (list.data?.worktrees ?? []).filter((worktree) => worktree.state === "available");
  const current = session.worktree_id ?? list.data?.worktrees.find((worktree) => worktree.home)?.id ?? "";
  const [chosen, setTarget] = useState("");
  const target = chosen || current;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = isActive(live.status);

  const submit = async () => {
    if (!target || running) return;
    setBusy(true);
    setError(null);
    try {
      const restarted = await api.sessions.restart(session.id, undefined, target);
      const app = useApp.getState();
      app.upsertSession(restarted);
      app.openSession(restarted.id);
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Could not restart the session.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Restart in a working tree"
      width="sm"
      description="Starts the same agent again in the working tree you choose. Its earlier output stays in its history."
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!target || running}>
            Restart
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FieldShell label="Working tree">
          {({ id }) => (
            <select
              id={id}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              className={selectClass}
            >
              {available.map((worktree) => (
                <option key={worktree.id} value={worktree.id}>
                  {worktreeLabel(worktree)} — {branchLabel(worktree)}
                </option>
              ))}
            </select>
          )}
        </FieldShell>
        {running ? (
          <Callout tone="warn">Stop the session first. A running agent never changes folder.</Callout>
        ) : null}
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}
