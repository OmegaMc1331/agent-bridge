import { FolderGit2, FolderInput, KeyRound, PlugZap, Power } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../components/Button";
import { Code } from "../components/Field";
import { Spinner } from "../components/Spinner";
import { Logo } from "../features/projects/Sidebar";
import { openDialog } from "../stores/dialogs";

function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="flex h-full items-center justify-center bg-canvas p-6">
      <div className="w-full max-w-md">{children}</div>
    </main>
  );
}

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-6 shadow-2xl shadow-black/30">
      <div className="mb-4 flex items-center gap-3">
        <span className="flex size-9 items-center justify-center rounded-lg border border-line-strong bg-raised text-ink-muted">
          {icon}
        </span>
        <h1 className="text-base font-semibold">{title}</h1>
      </div>
      <div className="flex flex-col gap-3 text-sm leading-6 text-ink-muted">{children}</div>
    </div>
  );
}

export function BootScreen() {
  return (
    <Centered>
      <div className="flex flex-col items-center gap-4 text-ink-muted" data-testid="booting">
        <Logo size={36} />
        <span className="flex items-center gap-2 text-sm">
          <Spinner size={14} />
          Connecting to Agent Bridge…
        </span>
      </div>
    </Centered>
  );
}

export function SignedOutScreen({ reason }: { reason: "no_token" | "expired_link" | "revoked" }) {
  return (
    <Centered>
      <Card
        icon={<KeyRound size={18} />}
        title={reason === "expired_link" ? "This sign-in link has expired" : "Sign in to Agent Bridge"}
      >
        <p data-testid="signed-out">
          {reason === "expired_link"
            ? "Sign-in links work once and only for two minutes."
            : reason === "revoked"
              ? "This browser was signed out."
              : "This workspace only opens from a one-time link created on this computer."}
        </p>
        <p>
          Run <Code>agent-bridge open</Code> in a terminal to open a signed-in window.
        </p>
        <p className="text-xs text-ink-faint">
          This keeps other websites and other users on this machine from controlling your agents.
        </p>
      </Card>
    </Centered>
  );
}

export function UnreachableScreen({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Centered>
      <Card icon={<PlugZap size={18} />} title="Agent Bridge is not reachable">
        <p data-testid="unreachable">{message}</p>
        <p>
          Start it again with <Code>agent-bridge</Code>. This page reconnects on its own.
        </p>
        <div>
          <Button size="sm" onClick={onRetry}>
            Try again now
          </Button>
        </div>
      </Card>
    </Centered>
  );
}

export function StoppedOverlay() {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-canvas/80 p-6 backdrop-blur-[2px]">
      <div className="w-full max-w-md" data-testid="stopped">
        <Card icon={<Power size={18} />} title="Agent Bridge has stopped">
          <p>All agent sessions were ended and their terminal history was saved.</p>
          <p>
            Run <Code>agent-bridge</Code> to start it again. This page reconnects automatically.
          </p>
        </Card>
      </div>
    </div>
  );
}

export function Welcome({ gitAvailable }: { gitAvailable: boolean }) {
  const steps = [
    ["Add a project", "Import a Git repository from this computer, or clone one."],
    ["Start an agent", "Codex, Claude Code, OpenCode, Gemini CLI, Antigravity or any terminal program."],
    [
      "Work side by side",
      "Run several agents at once in split or quad layouts. They keep running in the background.",
    ],
  ];
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-8">
      <div className="w-full max-w-lg" data-testid="welcome">
        <h1 className="text-xl font-semibold tracking-tight">One workspace. Independent agents.</h1>
        <p className="mt-2 text-sm leading-6 text-ink-muted">
          Agent Bridge runs your command-line coding agents in real terminals, each in its own process, and
          keeps them available from any browser tab on this computer.
        </p>
        <ol className="mt-6 flex flex-col gap-3">
          {steps.map(([title, text], index) => (
            <li key={title} className="flex gap-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line-strong text-xs text-ink-muted">
                {index + 1}
              </span>
              <div>
                <p className="text-sm font-medium">{title}</p>
                <p className="text-xs leading-5 text-ink-faint">{text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-7 flex gap-2">
          <Button
            variant="primary"
            icon={<FolderInput size={15} />}
            disabled={!gitAvailable}
            onClick={() => openDialog({ kind: "import-project" })}
          >
            Import repository
          </Button>
          <Button
            icon={<FolderGit2 size={15} />}
            disabled={!gitAvailable}
            onClick={() => openDialog({ kind: "clone-project" })}
          >
            Clone repository
          </Button>
        </div>
        {!gitAvailable ? (
          <p className="mt-3 text-xs text-warn">
            Git was not found on this computer. Install Git, then restart Agent Bridge.
          </p>
        ) : null}
      </div>
    </div>
  );
}
