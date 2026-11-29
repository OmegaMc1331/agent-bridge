import { useCallback, useEffect, useRef } from "react";

import { type SignIn, signIn, storeToken } from "../api/auth";
import { ApiError, onUnauthorized } from "../api/client";
import { useApp } from "../stores/app";

const RETRY = 3000;
let firstAttempt: Promise<SignIn> | null = null;

export function useBoot(): () => void {
  const retryRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const attempt = async (initial: boolean): Promise<void> => {
      if (timer) clearTimeout(timer);
      timer = null;
      const app = useApp.getState();
      const retry = (message: string) => {
        app.setPhase({ kind: "unreachable", message });
        timer = setTimeout(() => void attempt(false), RETRY);
      };
      try {
        const result = await (initial ? (firstAttempt ??= signIn()) : signIn());
        if (cancelled) return;
        if (result.kind === "signed_out") {
          app.setPhase({ kind: "signed_out", reason: result.reason });
          return;
        }
        if (result.kind === "unreachable") {
          retry(result.message);
          return;
        }
        await app.loadAll();
        if (!cancelled) app.setPhase({ kind: "ready" });
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) return;
        retry(error instanceof ApiError ? error.message : "Agent Bridge did not answer.");
      }
    };

    onUnauthorized(() => {
      storeToken(null);
      useApp.getState().setPhase({ kind: "signed_out", reason: "revoked" });
    });
    retryRef.current = () => void attempt(false);
    void attempt(true);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  return useCallback(() => retryRef.current(), []);
}
