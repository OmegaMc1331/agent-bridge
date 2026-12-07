import { create } from "zustand";

import { api } from "../api/client";
import type { IntegrationToken, IntegrationView, ScopeInfo } from "../api/types";

interface IntegrationsState {
  integrations: IntegrationView[];
  tokens: IntegrationToken[];
  scopes: ScopeInfo[];
  loaded: boolean;
  refresh(): Promise<void>;
}

export const useIntegrations = create<IntegrationsState>((set) => ({
  integrations: [],
  tokens: [],
  scopes: [],
  loaded: false,
  refresh: async () => {
    const [integrations, tokens, scopes] = await Promise.all([
      api.integrations.list(),
      api.tokens.list(),
      api.tokens.scopes(),
    ]);
    set({ integrations, tokens, scopes, loaded: true });
  },
}));

/** Adapters that can be chosen for a profile: turned on and working. */
export function usableAdapters(integrations: IntegrationView[]): IntegrationView[] {
  return integrations.filter((item) => item.adapter && item.enabled && item.status !== "error");
}
