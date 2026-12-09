// RC-35: the endurance runs' recovery of tokens whose management a daemon kill cut, at each step,
// against a real daemon in a data folder of its own. Run with `node --test scripts/token-ledger.test.mjs`;
// AGENT_BRIDGE_BIN and BRIDGE_FIXTURE_BIN name the binaries (release builds of target/ by default).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { alive, createHarness, sleep } from "./harness.mjs";
import { TokenLedger } from "./token-ledger.mjs";

const TOKENS = "/api/v1/integration-tokens";

function killHard(pid) {
  if (process.platform === "win32") execFileSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "pipe" });
  else process.kill(pid, "SIGKILL");
}

async function killDaemon(harness) {
  const { pid } = harness.daemonInfo();
  killHard(pid);
  for (let waited = 0; alive(pid); waited++) {
    assert.ok(waited < 200, "the daemon did not die");
    await sleep(50);
  }
}

// After a restart, a kept-alive connection to the killed daemon is reset on first use: the request
// never reached the new daemon, so it is sent again.
async function fresh(send) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (attempt >= 3 || !["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(error?.cause?.code)) throw error;
      await sleep(100);
    }
  }
}

async function request(harness, method, path, body) {
  const { port, token } = harness.daemonInfo();
  const response = await fresh(() =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function create(harness, name) {
  const created = await request(harness, "POST", TOKENS, { name, scopes: ["events:read"] });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body;
}

async function streamStatus(harness, secret) {
  const { port } = harness.daemonInfo();
  const response = await fresh(() =>
    fetch(`http://127.0.0.1:${port}/api/integrations/v1/events?limit=1`, {
      headers: { Authorization: `Bearer ${secret}`, "Agent-Bridge-API-Version": "1.1" },
    }),
  );
  await response.text();
  return response.status;
}

test("RC-35 a kill at each step of token management is recovered from after the restart", async () => {
  const harness = createHarness("agent-bridge-rc35-", { profile: process.env.RC35_PROFILE ?? "release" });
  try {
    harness.cli(["start"]);
    const kept = await create(harness, "kept by the run");
    const ledger = new TokenLedger();

    // The creation reached the database; its answer was lost with the daemon.
    ledger.creating("cut after its creation");
    const orphan = await create(harness, "cut after its creation");
    // The creation never reached the daemon.
    ledger.creating("cut before its creation");
    // Created and answered, revoked, the deletion cut.
    ledger.creating("cut before its deletion");
    const revoked = await create(harness, "cut before its deletion");
    ledger.created("cut before its deletion", revoked.token.id);
    assert.equal((await request(harness, "POST", `${TOKENS}/${revoked.token.id}/revoke`)).status, 200);
    // Deleted, the answer lost.
    ledger.creating("deleted, answer lost");
    const silent = await create(harness, "deleted, answer lost");
    ledger.created("deleted, answer lost", silent.token.id);
    assert.equal((await request(harness, "DELETE", `${TOKENS}/${silent.token.id}`)).status, 204);
    // Deleted and answered.
    ledger.creating("deleted");
    const done = await create(harness, "deleted");
    ledger.created("deleted", done.token.id);
    assert.equal((await request(harness, "DELETE", `${TOKENS}/${done.token.id}`)).status, 204);
    ledger.gone(done.token.id);

    await killDaemon(harness);
    harness.cli(["start"]);

    const listed = (await request(harness, "GET", TOKENS)).body;
    const settled = await ledger.settle(listed, async (id) => (await request(harness, "DELETE", `${TOKENS}/${id}`)).status);
    assert.deepEqual(
      settled.deletedAfterTheRun
        .map(({ name, how, state }) => ({ name, how, state }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      [
        { name: "cut after its creation", how: "by name", state: "active" },
        { name: "cut before its deletion", how: "by id", state: "revoked" },
      ],
    );
    assert.deepEqual(settled.neverCreated, ["cut before its creation"]);
    assert.deepEqual(settled.cameBack, []);
    assert.deepEqual(settled.failed, []);
    assert.deepEqual(ledger.pending(), { unanswered: [], undeleted: [] });

    const left = (await request(harness, "GET", TOKENS)).body.map((token) => token.id);
    assert.deepEqual(left, [kept.token.id], "only the token the run keeps is left");
    for (const secret of [orphan.secret, revoked.secret, silent.secret, done.secret]) {
      assert.equal(await streamStatus(harness, secret), 401, "a deleted token is refused");
    }
    assert.equal(await streamStatus(harness, kept.secret), 200, "the kept token still works");
  } finally {
    harness.cleanup();
  }
});

test("RC-35 a creation cut while in flight leaves either nothing or a token deleted after the restart", async () => {
  const harness = createHarness("agent-bridge-rc35-", { profile: process.env.RC35_PROFILE ?? "release" });
  try {
    harness.cli(["start"]);
    const outcomes = [];
    for (let round = 0; round < 5; round++) {
      const ledger = new TokenLedger();
      const name = `in flight ${round}`;
      ledger.creating(name);
      const { port, token } = harness.daemonInfo();
      const sent = fetch(`http://127.0.0.1:${port}${TOKENS}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name, scopes: ["events:read"] }),
      })
        .then(async (response) => ({ status: response.status, body: await response.json() }))
        .catch((error) => error);
      await sleep(round * 3);
      await killDaemon(harness);
      const answer = await sent;
      if (answer?.status === 201) ledger.created(name, answer.body.token.id);
      harness.cli(["start"]);
      const listed = (await request(harness, "GET", TOKENS)).body;
      const settled = await ledger.settle(listed, async (id) => (await request(harness, "DELETE", `${TOKENS}/${id}`)).status);
      assert.deepEqual(settled.failed, []);
      assert.deepEqual(settled.cameBack, []);
      assert.equal(settled.deletedAfterTheRun.length + settled.neverCreated.length, 1, JSON.stringify(settled));
      assert.deepEqual((await request(harness, "GET", TOKENS)).body, []);
      outcomes.push(settled.neverCreated.length ? "never created" : `deleted ${settled.deletedAfterTheRun[0].how}`);
    }
    console.log(`in-flight creations: ${outcomes.join(", ")}`);
  } finally {
    harness.cleanup();
  }
});

test("a token still listed after its deletion was answered is a failure, not deleted again", async () => {
  const ledger = new TokenLedger();
  ledger.creating("back");
  ledger.created("back", "a");
  ledger.gone("a");
  const removed = [];
  const settled = await ledger.settle([{ id: "a", name: "back", state: "active" }], async (id) => {
    removed.push(id);
    return 204;
  });
  assert.deepEqual(removed, []);
  assert.deepEqual(
    settled.cameBack.map((token) => token.id),
    ["a"],
  );
});

test("a deletion that fails after the run is reported with its status", async () => {
  const ledger = new TokenLedger();
  ledger.creating("stuck");
  ledger.created("stuck", "b");
  const settled = await ledger.settle([{ id: "b", name: "stuck", state: "revoked" }], async () => 500);
  assert.deepEqual(settled.failed, [{ id: "b", name: "stuck", state: "revoked", created_at: undefined, revoked_at: undefined, status: 500 }]);
  assert.deepEqual(ledger.pending().undeleted, ["b"]);
});
