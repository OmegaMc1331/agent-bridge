import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { cli, state, statePath } from "./env";

export default async function globalTeardown() {
  if (!existsSync(statePath())) return;
  const current = state();
  cli(["stop", "--yes"], { allowFailure: true });
  if (process.env.EXP_LOG_DIR && existsSync(join(current.data, "logs"))) {
    cpSync(join(current.data, "logs"), process.env.EXP_LOG_DIR, { recursive: true });
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(current.home, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    }
  }
}
