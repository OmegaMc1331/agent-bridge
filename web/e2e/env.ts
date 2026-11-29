import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..", "..");
const exe = process.platform === "win32" ? ".exe" : "";

function targetDir(): string {
  return process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(root, "target");
}

function binary(name: string, override: string | undefined): string {
  if (override) return resolve(override);
  for (const profile of ["release", "debug"]) {
    const candidate = join(targetDir(), profile, `${name}${exe}`);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} was not found; run cargo build first or set the path explicitly`);
}

export interface E2EState {
  home: string;
  data: string;
  port: number;
  url: string;
  repo: string;
  agentBridge: string;
  fixture: string;
}

export function locateBinaries() {
  return {
    agentBridge: binary("agent-bridge", process.env.AGENT_BRIDGE_BIN),
    fixture: binary("bridge-fixture", process.env.BRIDGE_FIXTURE_BIN),
  };
}

export function statePath(): string {
  return join(root, "web", "test-results", "e2e-state.json");
}

export function state(): E2EState {
  return JSON.parse(readFileSync(statePath(), "utf8")) as E2EState;
}

export function cli(args: string[], options: { allowFailure?: boolean } = {}) {
  const current = state();
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_BRIDGE_HOME: current.data };
  delete env.AGENT_BRIDGE_PORT;
  const result = spawnSync(current.agentBridge, args, {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (!options.allowFailure && result.status !== 0) {
    throw new Error(
      `agent-bridge ${args.join(" ")} failed (${result.status}): ${result.stderr}${result.stdout}`,
    );
  }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

export async function api<T = unknown>(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${state().port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function signInLink(): string {
  const current = state();
  const { stdout } = cli(["--no-browser", "--port", String(current.port)]);
  const match = /(http:\/\/localhost:\d+\/#launch=[0-9a-f]+)/.exec(stdout);
  if (!match?.[1]) throw new Error(`no sign-in link in: ${stdout}`);
  return match[1];
}

export function git(cwd: string, args: string[]) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Agent Bridge Tests",
      "-c",
      "user.email=tests@agent-bridge.invalid",
      "-c",
      "init.defaultBranch=main",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, stdio: "pipe" },
  );
}
