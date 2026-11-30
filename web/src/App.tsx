import { Dialogs } from "./app/Dialogs";
import { BootScreen, SignedOutScreen, StoppedOverlay, UnreachableScreen, Welcome } from "./app/Screens";
import { Toaster } from "./components/Toaster";
import { Sidebar } from "./features/projects/Sidebar";
import { Toolbar, Workspace } from "./features/terminals/Workspace";
import { useBoot } from "./hooks/useBoot";
import { useEventStream } from "./hooks/useEventStream";
import { useShortcuts } from "./hooks/useShortcuts";
import { useWorkspaceSync } from "./hooks/useWorkspaceSync";
import { useApp } from "./stores/app";

export function App() {
  const phase = useApp((state) => state.phase);
  const retry = useBoot();
  const live = phase.kind === "ready" || phase.kind === "stopped";
  useEventStream(live);
  useWorkspaceSync(live);
  useShortcuts(phase.kind === "ready");

  switch (phase.kind) {
    case "booting":
      return <BootScreen />;
    case "signed_out":
      return <SignedOutScreen reason={phase.reason} />;
    case "unreachable":
      return <UnreachableScreen message={phase.message} onRetry={retry} />;
    case "ready":
    case "stopped":
      return (
        <>
          <Shell />
          {phase.kind === "stopped" ? <StoppedOverlay /> : null}
        </>
      );
  }
}

function Shell() {
  const hasProjects = useApp((state) => state.projects.length > 0);
  const gitAvailable = useApp((state) => state.status?.git.available ?? true);
  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        {hasProjects ? (
          <>
            <Toolbar />
            <Workspace />
          </>
        ) : (
          <Welcome gitAvailable={gitAvailable} />
        )}
      </main>
      <Dialogs />
      <Toaster />
    </div>
  );
}
