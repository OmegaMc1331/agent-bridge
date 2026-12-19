// Upgrade from the published rc.3 to rc.4 and back, on the same data folder, with a revocation
// left in revocations.pending.  node rollback.mjs <rc.3 agent-bridge> <rc.4 agent-bridge> <out.json>
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [rc3, rc4, out] = process.argv.slice(2);
const home = mkdtempSync(join(os.tmpdir(), "agent-bridge-rollback-"));
const data = join(home, "data");
const env = { ...process.env, AGENT_BRIDGE_HOME: data };
delete env.AGENT_BRIDGE_PORT;
delete env.AGENT_BRIDGE_LOG;
const database = join(data, "agent-bridge.db");
const pendingFile = join(data, "revocations.pending");
const steps = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cli(binary, args) {
  const result = spawnSync(binary, args, { env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result.stdout;
}
const info = () => JSON.parse(readFileSync(join(data, "daemon.json"), "utf8"));

async function call(method, path, { token = info().token, body } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${info().port}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Agent-Bridge-API-Version": "1.1" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    } catch (error) {
      if (method !== "GET" || attempt >= 3) throw error;
      await sleep(100);
    }
  }
}

function read(sql, ...values) {
  const reader = new DatabaseSync(database, { readOnly: true });
  try {
    reader.exec("PRAGMA busy_timeout = 5000");
    return reader.prepare(sql).all(...values);
  } finally {
    reader.close();
  }
}

const pending = () => (existsSync(pendingFile) ? readFileSync(pendingFile, "utf8").split("\n").filter(Boolean).length : null);
const revokedInDatabase = (id) => read("SELECT revoked_at FROM integration_tokens WHERE id = ?", id)[0]?.revoked_at != null;

async function observe(label, binary, tokens, project) {
  cli(binary, ["start"]);
  const status = (await call("GET", "/api/v1/status")).body;
  const seen = { label, version: status.version, storage: status.storage ?? null, pendingLines: pending(), tokens: {} };
  for (const [name, token] of Object.entries(tokens)) {
    seen.tokens[name] = {
      answer: (await call("GET", "/api/integrations/v1/info", { token: token.secret })).status,
      revokedInDatabase: revokedInDatabase(token.id),
    };
  }
  seen.projectKept = (await call("GET", "/api/v1/projects")).body.some((each) => each.id === project);
  steps.push(seen);
  console.log(JSON.stringify(seen));
  return seen;
}

try {
  const repo = join(home, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "start"], { cwd: repo });

  // 1. rc.3 makes the data: three tokens, one revoked, and a project.
  cli(rc3, ["start"]);
  const project = (await call("POST", "/api/v1/projects", { body: { path: repo } })).body.id;
  const tokens = {};
  for (const name of ["a", "b", "c"]) {
    const created = await call("POST", "/api/v1/integration-tokens", { body: { name, scopes: ["projects:read"] } });
    tokens[name] = { id: created.body.token.id, secret: created.body.secret };
  }
  await call("POST", `/api/v1/integration-tokens/${tokens.a.id}/revoke`);
  cli(rc3, ["stop", "--yes"]);

  // 2. rc.4 on rc.3's data; b is revoked while another program holds the write lock, and rc.4 stops
  //    before the database is free: the revocation is in revocations.pending only.
  await observe("rc.4 after rc.3", rc4, tokens, project);
  const lock = new DatabaseSync(database);
  lock.exec("PRAGMA busy_timeout = 20000");
  lock.exec("BEGIN IMMEDIATE");
  const revoke = await call("POST", `/api/v1/integration-tokens/${tokens.b.id}/revoke`);
  const during = (await call("GET", "/api/v1/status")).body.storage;
  cli(rc4, ["stop", "--yes"]);
  lock.exec("ROLLBACK");
  lock.close();
  steps.push({ label: "rc.4 revokes b with the database locked, then stops", revoke: revoke.status, storage: during, pendingLines: pending(), bInDatabase: revokedInDatabase(tokens.b.id) });
  console.log(JSON.stringify(steps.at(-1)));

  // 3. Back to rc.3 without the documented step: rc.3 does not read revocations.pending.
  await observe("rc.3 straight after rc.4 (procedure not followed)", rc3, tokens, project);
  cli(rc3, ["stop", "--yes"]);

  // 4. rc.4 again: the pending revocation is applied before any request.
  await observe("rc.4 again", rc4, tokens, project);
  cli(rc4, ["stop", "--yes"]);

  // 5. The documented procedure: rc.4 started once with the database free left nothing pending,
  //    so rc.3 refuses b.
  await observe("rc.3 after the documented procedure", rc3, tokens, project);
  cli(rc3, ["stop", "--yes"]);
} catch (error) {
  steps.push({ crashed: String(error?.stack ?? error) });
  console.log(String(error?.stack ?? error));
  try {
    cli(rc4, ["stop", "--yes"]);
  } catch {}
  try {
    cli(rc3, ["stop", "--yes"]);
  } catch {}
} finally {
  writeFileSync(out, `${JSON.stringify({ steps }, null, 2)}\n`);
  rmSync(home, { recursive: true, force: true });
}
