#!/usr/bin/env node
// FQ2-F05 (v1.0.0-rc.4): what becomes of the daemon's writes while another program holds the
// database's write lock, and while the database refuses one kind of write.
//
// Each cycle holds the write lock from T0 for one of --locks (milliseconds). Meanwhile:
//   - a session whose program exits 1 s after T0: its exit, the end of its run, its final terminal
//     and its events are written by the daemon on its own (background writes);
//   - requests that write: a token created, a session created, a session renamed, a token revoked;
//   - a valid token and the revoked one, each used once the revocation is answered (timed).
// Once the lock is released, and the daemon has had up to 150 s to catch up, it checks:
//   accepted       what a request answered as done is in the database
//   rejected       what a request answered with an error left nothing behind
//   explicit       such an error is 503 storage_busy
//   background     the exit, the run's end and its event are recorded
//   noFailedWrites the daemon gave up no write (status.storage.writes_failed, the journal's lost count)
//   authorization  the valid token is let in and the revoked one refused within 250 ms, lock or not
//   revocation     the revocation is answered within 1 s, and in the database once the lock is gone
// A last cycle (--refuse) makes the database refuse the end of runs with an error that is not a
// lock: the daemon must count and log the write it gave up, never report it written, and the run
// must be found interrupted after a restart. After every cycle the daemon is restarted and the
// same is checked again.
//
//   AGENT_BRIDGE_BIN=<agent-bridge> BRIDGE_FIXTURE_BIN=<bridge-fixture> \
//     node scripts/storage-faults.mjs --locks 1000,5000,15000,30000,60000 --out storage.json
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { alive, createHarness, machine, now, round, sleep } from "./harness.mjs";

const { values: options } = parseArgs({
  allowNegative: true,
  options: {
    locks: { type: "string", default: "1000,5000,15000,30000,60000" },
    refuse: { type: "boolean", default: true },
    out: { type: "string" },
  },
});
const LOCKS = options.locks.split(",").map(Number);
const CATCH_UP_MS = 150_000;
const AUTHORIZATION_MS = 250;
const REVOCATION_MS = 1000;
const API = "/api/integrations/v1";

const harness = createHarness("agent-bridge-storage-");
const { bridge, fixture, home, cli, daemonInfo, api, gitRepository, cleanup } = harness;
const databasePath = join(home, "data", "agent-bridge.db");
const results = { machine: machine(), binary: bridge, locks: LOCKS, cycles: [], errors: [] };
const startedAt = now();
const failure = (what, detail) => results.errors.push({ at: round((now() - startedAt) / 1000), what, detail: String(detail?.stack ?? detail).slice(0, 400) });

// After a restart, a kept-alive connection to the previous daemon is reset on first use: the
// request never reached the new daemon. A read is then sent again, and the resend counted; a
// write never is.
const RESET = ["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"];
results.resent = 0;

async function call(method, path, { token = daemonInfo().token, body } = {}) {
  const started = now();
  try {
    let response;
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetch(`http://127.0.0.1:${daemonInfo().port}${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Agent-Bridge-API-Version": "1.1" },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(200_000),
        });
        break;
      } catch (error) {
        if (method !== "GET" || attempt >= 3 || !RESET.includes(error?.cause?.code)) throw error;
        results.resent += 1;
        await sleep(100);
      }
    }
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, body: json, ms: round(now() - started) };
  } catch (error) {
    return { status: null, error: String(error?.cause?.code ?? error), ms: round(now() - started) };
  }
}

function read(sql, ...values) {
  const reader = new DatabaseSync(databasePath, { readOnly: true });
  try {
    reader.exec("PRAGMA busy_timeout = 5000");
    return reader.prepare(sql).all(...values);
  } finally {
    reader.close();
  }
}

function holdLock(ms) {
  const locker = new DatabaseSync(databasePath);
  locker.exec("PRAGMA busy_timeout = 30000");
  locker.exec("BEGIN IMMEDIATE");
  return sleep(ms).then(() => {
    locker.exec("ROLLBACK");
    locker.close();
    return now();
  });
}

function refuseRunEnds() {
  const writer = new DatabaseSync(databasePath);
  writer.exec("PRAGMA busy_timeout = 30000");
  writer.exec(
    "CREATE TRIGGER refuse_run_end BEFORE UPDATE OF ended_at ON session_executions WHEN NEW.ended_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END",
  );
  return () => {
    writer.exec("DROP TRIGGER refuse_run_end");
    writer.close();
  };
}

async function counters() {
  const status = (await call("GET", "/api/v1/status")).body;
  const supervision = (await call("GET", "/api/v1/supervision")).body;
  return { ...status.storage, lost: supervision.journal.lost };
}

async function token(name, scopes = ["projects:read"]) {
  const created = await call("POST", "/api/v1/integration-tokens", { body: { name, scopes } });
  if (created.status !== 201) throw new Error(`token: ${created.status} ${JSON.stringify(created.body)}`);
  return { id: created.body.token.id, secret: created.body.secret };
}

async function session(project, profile) {
  const created = await call("POST", "/api/v1/sessions", { body: { project_id: project.id, profile_id: profile, cols: 80, rows: 24 } });
  if (created.status !== 201) throw new Error(`session: ${created.status} ${JSON.stringify(created.body)}`);
  return created.body;
}

async function until(what, limitMs, check) {
  const from = now();
  while (now() - from < limitMs) {
    const found = await check();
    if (found) return round(now() - from);
    await sleep(250);
  }
  failure("catch-up", `${what} not seen within ${limitMs} ms`);
  return null;
}

async function restart() {
  const { pid } = daemonInfo();
  cli(["stop", "--yes"]);
  while (alive(pid)) await sleep(100);
  cli(["start"]);
}

// What a cycle's requests and background writes left, read from the database itself.
function persisted(cycle) {
  const exit = read("SELECT status, exit_code FROM sessions WHERE id = ?", cycle.exiting)[0];
  const runs = read("SELECT state FROM session_executions WHERE session_id = ?", cycle.exiting);
  const exitedEvents = read("SELECT COUNT(*) AS count FROM supervision_events WHERE session_id = ? AND kind = 'session_exited'", cycle.exiting)[0].count;
  const created = read("SELECT COUNT(*) AS count FROM integration_tokens WHERE name = ?", cycle.tokenName)[0].count;
  const sessions = read("SELECT COUNT(*) AS count FROM sessions WHERE name = ?", cycle.sessionName)[0].count;
  const renamed = read("SELECT name FROM sessions WHERE id = ?", cycle.renamed)[0]?.name === cycle.newName;
  const revoked = read("SELECT revoked_at FROM integration_tokens WHERE id = ?", cycle.revoked)[0]?.revoked_at != null;
  return { exitStatus: exit?.status, exitCode: exit?.exit_code, runStates: runs.map((run) => run.state), exitedEvents, created, sessions, renamed, revoked };
}

function judge(cycle, seen, refused) {
  const ok = (answer) => answer.status !== null && answer.status < 300;
  const checks = {
    accepted:
      (!ok(cycle.answers.createToken) || seen.created === 1) &&
      (!ok(cycle.answers.createSession) || seen.sessions === 1) &&
      (!ok(cycle.answers.rename) || seen.renamed) &&
      (!ok(cycle.answers.revoke) || seen.revoked),
    rejected:
      (ok(cycle.answers.createToken) || seen.created === 0) &&
      (ok(cycle.answers.createSession) || seen.sessions === 0) &&
      (ok(cycle.answers.rename) || !seen.renamed),
    // A request that failed because the database stayed busy says so.
    explicit: [cycle.answers.createToken, cycle.answers.createSession, cycle.answers.rename].every(
      (answer) => ok(answer) || (answer.status === 503 && answer.body?.error?.code === "storage_busy"),
    ),
    authorization:
      cycle.answers.valid.status === 200 && cycle.answers.valid.ms <= AUTHORIZATION_MS &&
      cycle.answers.refused.status === 401 && cycle.answers.refused.body?.error?.code === "token_revoked" && cycle.answers.refused.ms <= AUTHORIZATION_MS,
    revocation: cycle.answers.revoke.status === 200 && cycle.answers.revoke.ms <= REVOCATION_MS && seen.revoked,
  };
  if (refused) {
    // The end of the run was refused: given up, counted and never shown as written; a restart finds it interrupted.
    checks.failedWriteCounted = cycle.after.writes_failed - cycle.before.writes_failed >= 1;
    checks.runNotShownEnded = seen.runStates.every((state) => state !== "exited");
  } else {
    checks.background = seen.exitStatus === "exited" && seen.exitCode === 0 && seen.runStates.length === 1 && seen.runStates[0] === "exited" && seen.exitedEvents === 1;
    checks.noFailedWrites = cycle.after.writes_failed === cycle.before.writes_failed && cycle.after.lost === cycle.before.lost;
  }
  return checks;
}

async function cycle(index, project, lockMs, refuse) {
  const tag = `${index}-${lockMs}`;
  const cycle = { index, lockMs, refuse, tokenName: `created ${tag}`, sessionName: `created ${tag}`, newName: `renamed ${tag}` };
  const valid = await token(`valid ${tag}`);
  const revoked = await token(`revoked ${tag}`);
  const holder = await session(project, "holder");
  cycle.renamed = holder.id;
  cycle.revoked = revoked.id;
  cycle.before = await counters();
  const exiting = await session(project, "napper");
  cycle.exiting = exiting.id;
  const allow = refuse ? refuseRunEnds() : null;
  const released = refuse ? null : holdLock(lockMs);
  const asked = now();
  const revoke = call("POST", `/api/v1/integration-tokens/${revoked.id}/revoke`);
  const requests = Promise.all([
    call("POST", "/api/v1/integration-tokens", { body: { name: cycle.tokenName, scopes: ["projects:read"] } }),
    call("POST", "/api/v1/sessions", { body: { project_id: project.id, profile_id: "holder", name: cycle.sessionName, cols: 80, rows: 24 } }),
    call("PATCH", `/api/v1/sessions/${holder.id}`, { body: { name: cycle.newName } }),
  ]);
  const revokeAnswer = await revoke;
  const [validAnswer, refusedAnswer] = await Promise.all([call("GET", `${API}/info`, { token: valid.secret }), call("GET", `${API}/info`, { token: revoked.secret })]);
  const [createToken, createSession, rename] = await requests;
  cycle.answers = { revoke: revokeAnswer, valid: validAnswer, refused: refusedAnswer, createToken, createSession, rename };
  cycle.releasedMs = released ? round((await released) - asked) : null;
  if (refuse) {
    await until("the exit", 30_000, async () => read("SELECT status FROM sessions WHERE id = ?", exiting.id)[0]?.status === "exited");
    await sleep(1000);
  } else {
    cycle.caughtUpMs = await until("the exit, the run's end and the revocation", CATCH_UP_MS, async () => {
      const seen = persisted(cycle);
      return seen.exitStatus === "exited" && seen.runStates[0] === "exited" && seen.exitedEvents === 1 && (revokeAnswer.status !== 200 || seen.revoked);
    });
  }
  cycle.after = await counters();
  cycle.seen = persisted(cycle);
  allow?.();
  await call("POST", `/api/v1/sessions/${holder.id}/stop`);
  await restart();
  cycle.afterRestart = persisted(cycle);
  cycle.refusedAfterRestart = await call("GET", `${API}/info`, { token: revoked.secret });
  cycle.checks = judge(cycle, cycle.seen, refuse);
  cycle.checks.sameAfterRestart = refuse
    ? cycle.afterRestart.runStates.every((state) => state === "interrupted")
    : JSON.stringify(cycle.afterRestart) === JSON.stringify(cycle.seen);
  cycle.checks.refusedAfterRestart = revokeAnswer.status !== 200 || cycle.refusedAfterRestart.status === 401;
  results.cycles.push(cycle);
  const summary = Object.entries(cycle.checks).filter(([, value]) => !value).map(([name]) => name);
  console.log(`cycle ${tag}${refuse ? " refused" : ""}: ${summary.length ? `FAIL ${summary.join(",")}` : "PASS"} answers ${Object.entries(cycle.answers).map(([name, answer]) => `${name}=${answer.status}/${answer.ms}ms`).join(" ")}`);
}

try {
  cli(["start"]);
  const project = await api("POST", "/api/v1/projects", { path: gitRepository() });
  await api("POST", "/api/v1/agents", { id: "holder", name: "holder", command: fixture, args: ["sleep", "600"] });
  await api("POST", "/api/v1/agents", { id: "napper", name: "napper", command: fixture, args: ["sleep", "1"] });
  let index = 0;
  for (const lockMs of LOCKS) await cycle(index++, project, lockMs, false).catch((error) => failure(`cycle ${lockMs}`, error));
  if (options.refuse) await cycle(index++, project, 0, true).catch((error) => failure("refused cycle", error));
} catch (error) {
  results.crashed = String(error?.stack ?? error);
} finally {
  try {
    cli(["stop", "--yes"]);
  } catch {
    // Already stopped.
  }
  try {
    cleanup();
  } catch (error) {
    failure("cleanup", error);
  }
}

results.checks = {
  completed: !results.crashed && results.cycles.length === LOCKS.length + (options.refuse ? 1 : 0),
  everyCycle: results.cycles.every((cycle) => Object.values(cycle.checks).every(Boolean)),
  noErrors: results.errors.length === 0,
};
results.passed = Object.values(results.checks).every(Boolean);
if (options.out) {
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(results, null, 2)}\n`);
}
console.log(`storage faults ${results.passed ? "PASS" : "FAIL"} cycles=${results.cycles.length} platform=${results.machine.platform}-${results.machine.arch}`);
console.log(`checks ${JSON.stringify(results.checks)}`);
if (results.errors.length) console.log(`errors ${JSON.stringify(results.errors.slice(0, 5))}`);
if (results.crashed) console.log(`crashed ${results.crashed}`);
process.exit(results.passed ? 0 : 1);
