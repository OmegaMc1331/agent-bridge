import { useState } from "react";

import { ApiError, api } from "../../api/client";
import type { ExportFormat, ExportScope, Session } from "../../api/types";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Callout } from "../../components/Field";
import { useApp } from "../../stores/app";

const MAX_NAME = 60;

export function exportFileName(name: string, format: ExportFormat, now: Date = new Date()): string {
  const base =
    name
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/[^\w.-]+/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "")
      .slice(0, MAX_NAME)
      .replace(/[-.]+$/g, "") || "session";
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}`;
  return `${base}-${stamp}.${format === "ansi" ? "ansi" : "txt"}`;
}

function download(content: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Choice<T> {
  value: T;
  title: string;
  detail: string;
}

function Choices<T extends string>({
  legend,
  name,
  value,
  choices,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  choices: Choice<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-xs font-medium text-ink-muted">{legend}</legend>
      {choices.map((choice) => (
        <label
          key={choice.value}
          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors ${
            choice.value === value
              ? "border-accent/60 bg-accent/6"
              : "border-line-strong hover:border-ink-faint"
          }`}
        >
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={choice.value === value}
            onChange={() => onChange(choice.value)}
            className="mt-0.5 accent-[var(--color-accent)]"
          />
          <span className="flex flex-col">
            <span className="text-sm text-ink">{choice.title}</span>
            <span className="text-xs text-ink-faint">{choice.detail}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function ExportDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const scrollback = useApp((state) => state.preferences.terminal.scrollback_lines);
  const [scope, setScope] = useState<ExportScope>("all");
  const [format, setFormat] = useState<ExportFormat>("text");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileName = exportFileName(session.name, format);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.sessions.export(session.id, format, scope);
      download(result.content, fileName);
      const lines = `${result.lines.toLocaleString()} ${result.lines === 1 ? "line" : "lines"}`;
      useApp
        .getState()
        .notify(
          result.truncated
            ? `Saved ${fileName} (${lines}). Older output had already been dropped by the scrollback limit, so the file starts at the oldest line still kept.`
            : `Saved ${fileName} (${lines}).`,
        );
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "The output could not be exported.");
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Export ${session.name}`}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissible={!busy}
      width="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Export
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Choices
          legend="What to export"
          name="export-scope"
          value={scope}
          onChange={setScope}
          choices={[
            {
              value: "all",
              title: "Everything Agent Bridge kept",
              detail: `The history and the screen, up to ${scrollback.toLocaleString()} lines of scrollback.`,
            },
            { value: "visible", title: "The screen only", detail: "What the terminal shows right now." },
          ]}
        />
        <Choices
          legend="Format"
          name="export-format"
          value={format}
          onChange={setFormat}
          choices={[
            { value: "text", title: "Plain text (.txt)", detail: "Text only, without colours." },
            {
              value: "ansi",
              title: "Text with colours (.ansi)",
              detail: "Keeps colours and styles as escape codes, for viewing in a terminal.",
            },
          ]}
        />
        <Callout tone="warn" title="Check the output before you share it">
          Terminal output can contain secrets such as tokens, passwords or keys. The file is saved unencrypted
          wherever your browser puts downloads. It is never sent anywhere else.
        </Callout>
        <p className="text-xs text-ink-faint">
          File name: <span className="font-mono text-ink-muted">{fileName}</span>
        </p>
        {error ? <Callout tone="error">{error}</Callout> : null}
      </div>
    </Dialog>
  );
}
