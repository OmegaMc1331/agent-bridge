import { type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes, useId } from "react";

interface FieldShellProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (props: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}

export function FieldShell({ label, hint, error, children }: FieldShellProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-ink">
        {label}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {error ? (
        <p id={errorId} className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs text-ink-faint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const inputClass =
  "w-full rounded-md border bg-canvas px-3 text-sm text-ink placeholder:text-ink-faint transition-colors focus:outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-60";

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  mono?: boolean;
  trailing?: ReactNode;
}

export function TextField({
  label,
  hint,
  error,
  mono = false,
  trailing,
  className = "",
  ...rest
}: TextFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy, invalid }) => (
        <div className="flex gap-2">
          <input
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            spellCheck={false}
            autoComplete="off"
            className={`${inputClass} h-8.5 ${invalid ? "border-danger/60" : "border-line-strong focus:border-accent/60"} ${
              mono ? "font-mono text-[13px]" : ""
            } ${className}`}
            {...rest}
          />
          {trailing}
        </div>
      )}
    </FieldShell>
  );
}

export interface TextAreaFieldProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> {
  label: string;
  hint?: ReactNode;
  error?: string | null;
}

export function TextAreaField({ label, hint, error, className = "", ...rest }: TextAreaFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy, invalid }) => (
        <textarea
          id={id}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          spellCheck={false}
          className={`${inputClass} min-h-20 py-2 font-mono text-[13px] leading-5 ${
            invalid ? "border-danger/60" : "border-line-strong focus:border-accent/60"
          } ${className}`}
          {...rest}
        />
      )}
    </FieldShell>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.86em] text-ink">
      {children}
    </code>
  );
}

export function Callout({
  tone = "info",
  title,
  children,
}: {
  tone?: "info" | "warn" | "error";
  title?: string;
  children: ReactNode;
}) {
  const tones = {
    info: "border-info/25 bg-info/8 text-ink",
    warn: "border-warn/30 bg-warn/8 text-ink",
    error: "border-danger/30 bg-danger/8 text-ink",
  };
  return (
    <div
      role={tone === "error" ? "alert" : "note"}
      className={`rounded-lg border px-3.5 py-2.5 text-sm ${tones[tone]}`}
    >
      {title ? <p className="mb-0.5 font-medium">{title}</p> : null}
      <div className="text-ink-muted">{children}</div>
    </div>
  );
}
