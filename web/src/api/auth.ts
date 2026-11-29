import { ApiError, api, setAuthToken } from "./client";

export const TOKEN_KEY = "agent-bridge.token";
const LAUNCH_PATTERN = /^#launch=([0-9a-f]{16,128})$/i;

export function readStoredToken(storage: Storage | undefined = safeStorage()): string | null {
  try {
    return storage?.getItem(TOKEN_KEY) ?? null;
  } catch {
    return null;
  }
}

export function storeToken(value: string | null, storage: Storage | undefined = safeStorage()): void {
  setAuthToken(value);
  try {
    if (value) storage?.setItem(TOKEN_KEY, value);
    else storage?.removeItem(TOKEN_KEY);
  } catch {
    return;
  }
}

function safeStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function takeLaunchCode(location: Location = window.location, history: History = window.history) {
  if (!location.hash) return null;
  const match = LAUNCH_PATTERN.exec(location.hash);
  history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  return match?.[1] ?? null;
}

export type SignIn =
  | { kind: "signed_in" }
  | { kind: "signed_out"; reason: "no_token" | "expired_link" | "revoked" }
  | { kind: "unreachable"; message: string };

export async function signIn(): Promise<SignIn> {
  const code = takeLaunchCode();
  let linkFailed = false;
  if (code) {
    try {
      const { token } = await api.exchange(code);
      storeToken(token);
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        return { kind: "unreachable", message: error.message };
      }
      linkFailed = true;
    }
  }
  const stored = readStoredToken();
  if (!stored) return { kind: "signed_out", reason: linkFailed ? "expired_link" : "no_token" };
  setAuthToken(stored);
  try {
    await api.status();
    return { kind: "signed_in" };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      storeToken(null);
      return { kind: "signed_out", reason: linkFailed ? "expired_link" : "revoked" };
    }
    if (error instanceof ApiError && error.status === 0)
      return { kind: "unreachable", message: error.message };
    throw error;
  }
}
