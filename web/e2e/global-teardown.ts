import { existsSync, rmSync } from "node:fs";

import { cli, state, statePath } from "./env";

export default async function globalTeardown() {
  if (!existsSync(statePath())) return;
  const current = state();
  cli(["stop", "--yes"], { allowFailure: true });
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(current.home, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    }
  }
}
