import { api } from "../api/client";
import { DeleteProfileDialog, ProfileEditorDialog } from "../features/agents/ProfileEditor";
import { SettingsDialog } from "../features/agents/SettingsDialog";
import { CommandPalette } from "../features/commands/Palette";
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
      return <NewSessionDialog projectId={dialog.projectId} onClose={onClose} />;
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
    case "palette":
      return <CommandPalette onClose={onClose} />;
    case "layouts":
      return <LayoutsDialog onClose={onClose} />;
  }
}
