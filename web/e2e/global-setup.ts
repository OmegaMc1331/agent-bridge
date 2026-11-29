import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { type E2EState, cli, git, locateBinaries, statePath } from "./env";

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

export default async function globalSetup() {
  const { agentBridge, fixture } = locateBinaries();
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-bridge-e2e-")));
  const repo = join(home, "demo-repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "--quiet"]);
  writeFileSync(join(repo, "README.md"), "# Demo\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "--quiet", "-m", "Initial commit"]);
  const port = await freePort();
  const current: E2EState = {
    home,
    data: join(home, "data"),
    port,
    url: `http://localhost:${port}`,
    repo,
    agentBridge,
    fixture,
  };
  mkdirSync(dirname(statePath()), { recursive: true });
  writeFileSync(statePath(), JSON.stringify(current, null, 2));
  cli(["start", "--port", String(port)]);
}
