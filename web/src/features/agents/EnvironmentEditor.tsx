import { Eye, EyeOff, Plus, X } from "lucide-react";
import { useState } from "react";

import { ApiError, api } from "../../api/client";
import { Button, IconButton } from "../../components/Button";

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface EnvRow {
  key: number;
  name: string;
  value: string | null;
}

let nextKey = 0;

export function envRow(name = "", value: string | null = ""): EnvRow {
  nextKey += 1;
  return { key: nextKey, name, value };
}

export function rowsFromProfile(env: Record<string, null> | undefined): EnvRow[] {
  return Object.keys(env ?? {}).map((name) => envRow(name, null));
}

export function environmentInput(rows: readonly EnvRow[]): {
  env: Record<string, string | null>;
  error: string | null;
} {
  const env: Record<string, string | null> = {};
  for (const [index, row] of rows.entries()) {
    const name = row.name.trim();
    if (!name) {
      if (row.value) return { env, error: `Variable ${String(index + 1)} needs a name.` };
      continue;
    }
    if (!ENV_NAME.test(name)) return { env, error: `“${name}” is not a valid variable name.` };
    if (name in env) return { env, error: `“${name}” is listed twice.` };
    env[name] = row.value;
  }
  return { env, error: null };
}

const inputClass =
  "h-8 min-w-0 rounded-md border border-line-strong bg-canvas px-2.5 font-mono text-[13px] text-ink placeholder:font-sans placeholder:text-ink-faint focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/40";

export function EnvironmentEditor({
  rows,
  onChange,
  profileId,
  inherited,
  error,
}: {
  rows: readonly EnvRow[];
  onChange: (rows: EnvRow[]) => void;
  profileId: string | null;
  inherited: readonly string[];
  error: string | null;
}) {
  const [shown, setShown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const hidden = rows.some((row) => row.value === null);

  const update = (key: number, change: Partial<EnvRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const toggle = async () => {
    if (shown) {
      setShown(false);
      return;
    }
    if (hidden && profileId) {
      setLoading(true);
      try {
        const stored = (await api.agents.environment(profileId)).env;
        onChange(
          rows.map((row) =>
            row.value === null && row.name in stored ? { ...row, value: stored[row.name] ?? "" } : row,
          ),
        );
        setFailure(null);
      } catch (problem) {
        setFailure(problem instanceof ApiError ? problem.message : "The stored values could not be loaded.");
        return;
      } finally {
        setLoading(false);
      }
    }
    setShown(true);
  };

  return (
    <div className="flex flex-col gap-1.5" role="group" aria-labelledby="environment-label">
      <div className="flex items-center justify-between gap-2">
        <span id="environment-label" className="text-[13px] font-medium text-ink">
          Environment variables
        </span>
        <div className="flex items-center gap-1">
          {rows.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              busy={loading}
              icon={shown ? <EyeOff size={13} /> : <Eye size={13} />}
              onClick={() => void toggle()}
            >
              {shown ? "Hide values" : "Show values"}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus size={13} />}
            onClick={() => onChange([...rows, envRow()])}
          >
            Add variable
          </Button>
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {rows.map((row, index) => {
            const label = row.name.trim() || `variable ${String(index + 1)}`;
            const replaces = inherited.includes(row.name.trim());
            return (
              <li key={row.key} className="flex flex-col gap-0.5" data-testid="env-row">
                <div className="flex items-center gap-1.5">
                  <input
                    aria-label={`Name of ${label}`}
                    value={row.name}
                    placeholder="NAME"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) =>
                      update(row.key, {
                        name: event.target.value,
                        value: row.value === null ? "" : row.value,
                      })
                    }
                    className={`${inputClass} w-2/5`}
                  />
                  <input
                    aria-label={`Value of ${label}`}
                    type={shown ? "text" : "password"}
                    value={row.value ?? ""}
                    placeholder={row.value === null ? "Stored value, hidden" : "value"}
                    spellCheck={false}
                    autoComplete="new-password"
                    onChange={(event) => update(row.key, { value: event.target.value })}
                    className={`${inputClass} flex-1`}
                  />
                  <IconButton
                    label={`Remove ${label}`}
                    onClick={() => onChange(rows.filter((candidate) => candidate.key !== row.key))}
                  >
                    <X size={13} />
                  </IconButton>
                </div>
                {replaces ? (
                  <p className="text-[11px] text-ink-faint">
                    Replaces the {row.name.trim()} that agents would otherwise inherit.
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {error || failure ? (
        <p className="text-xs text-danger" role="alert">
          {error ?? failure}
        </p>
      ) : (
        <p className="text-xs leading-5 text-ink-faint">
          Agents inherit the environment Agent Bridge was started with; these are added on top. Values are
          stored unencrypted in Agent Bridge&apos;s local database and the agent can read or print them.
          Hiding them here only keeps them off the screen, so keep API keys and tokens out: agents read their
          own credentials.
        </p>
      )}
    </div>
  );
}
