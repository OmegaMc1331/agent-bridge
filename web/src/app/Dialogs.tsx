import { api } from "../api/client";
import { DeleteProfileDialog, ProfileEditorDialog } from "../features/agents/ProfileEditor";
import {
  ExportProfileDialog,
  ImportProfileDialog,
  ReviewProfileDialog,
} from "../features/agents/ProfileTransfer";
import { SettingsDialog } from "../features/agents/SettingsDialog";
import { CommandPalette } from "../features/commands/Palette";
import {
  CreateBranchDialog,
  CreateWorktreeDialog,
  ForgetWorktreeDialog,
  ImportWorktreeDialog,
  RelocateWorktreeDialog,
  RemoveWorktreeDialog,
  RestartInWorktreeDialog,
  SwitchBranchDialog,
} from "../features/git/GitDialogs";
import {
  CloneProjectDialog,
  ImportProjectDialog,
  RemoveProjectDialog,
} from "../features/projects/ProjectDialogs";
import {
  DeleteSessionDialog,
  NewSessionDialog,
  RenameDialog,
  StopSessionDialog,
} from "../features/sessions/SessionDialogs";
import { LayoutsDialog } from "../features/layouts/LayoutsDialog";
import { ExportDialog } from "../features/terminals/ExportDialog";
import { useApp } from "../stores/app";
import { type OpenDialog, useDialogs } from "../stores/dialogs";

export function Dialogs() {
  const stack = useDialogs((state) => state.stack);
  const close = useDialogs((state) => state.close);
  return (
    <>
      {stack.map((dialog) => (
        <DialogFor key={dialog.key} dialog={dialog} onClose={() => close(dialog.key)} />
      ))}
    </>
  );
}

function DialogFor({ dialog, onClose }: { dialog: OpenDialog; onClose: () => void }) {
  switch (dialog.kind) {
    case "import-project":
      return <ImportProjectDialog onClose={onClose} />;
    case "clone-project":
      return <CloneProjectDialog onClose={onClose} />;
    case "new-session":
      return (
        <NewSessionDialog
          projectId={dialog.projectId}
          worktreeId={dialog.worktreeId ?? null}
          onClose={onClose}
        />
      );
    case "rename-project":
      return (
        <RenameDialog
          title="Rename project"
          initial={dialog.project.name}
          onClose={onClose}
          onSave={async (name) => {
            const project = await api.projects.rename(dialog.project.id, name);
            const app = useApp.getState();
            app.setProjectList(
              app.projects.map((candidate) => (candidate.id === project.id ? project : candidate)),
            );
          }}
        />
      );
    case "remove-project":
      return <RemoveProjectDialog project={dialog.project} onClose={onClose} />;
    case "rename-session":
      return (
        <RenameDialog
          title="Rename session"
          initial={dialog.session.name}
          onClose={onClose}
          onSave={async (name) => {
            useApp.getState().upsertSession(await api.sessions.rename(dialog.session.id, name));
          }}
        />
      );
    case "stop-session":
      return <StopSessionDialog session={dialog.session} restart={dialog.restart} onClose={onClose} />;
    case "delete-session":
      return <DeleteSessionDialog session={dialog.session} onClose={onClose} />;
    case "export-session":
      return <ExportDialog session={dialog.session} onClose={onClose} />;
    case "settings":
      return <SettingsDialog tab={dialog.tab} onClose={onClose} />;
    case "edit-profile":
      return <ProfileEditorDialog profile={dialog.profile} preset={dialog.preset} onClose={onClose} />;
    case "delete-profile":
      return <DeleteProfileDialog profile={dialog.profile} onClose={onClose} />;
    case "export-profile":
      return <ExportProfileDialog profile={dialog.profile} onClose={onClose} />;
    case "import-profile":
      return <ImportProfileDialog onClose={onClose} />;
    case "review-profile":
      return <ReviewProfileDialog profile={dialog.profile} onClose={onClose} />;
    case "palette":
      return <CommandPalette onClose={onClose} />;
    case "layouts":
      return <LayoutsDialog onClose={onClose} />;
    case "create-worktree":
      return (
        <CreateWorktreeDialog
          projectId={dialog.projectId}
          mode={dialog.mode}
          branch={dialog.branch}
          start={dialog.start}
          thenSession={dialog.thenSession}
          onClose={onClose}
        />
      );
    case "import-worktree":
      return <ImportWorktreeDialog projectId={dialog.projectId} path={dialog.path} onClose={onClose} />;
    case "remove-worktree":
      return <RemoveWorktreeDialog worktree={dialog.worktree} onClose={onClose} />;
    case "forget-worktree":
      return <ForgetWorktreeDialog worktree={dialog.worktree} onClose={onClose} />;
    case "switch-branch":
      return <SwitchBranchDialog worktree={dialog.worktree} branch={dialog.branch} onClose={onClose} />;
    case "create-branch":
      return (
        <CreateBranchDialog
          projectId={dialog.projectId}
          repositoryId={dialog.repositoryId}
          start={dialog.start}
          onClose={onClose}
        />
      );
    case "relocate-worktree":
      return <RelocateWorktreeDialog worktree={dialog.worktree} onClose={onClose} />;
    case "restart-in-worktree":
      return <RestartInWorktreeDialog session={dialog.session} onClose={onClose} />;
  }
}
