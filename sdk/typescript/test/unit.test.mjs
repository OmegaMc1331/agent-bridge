import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";

import { AdapterClient, AgentBridgeClient, AgentBridgeError } from "../dist/index.js";
import { parseFrame } from "../dist/stream.js";

const SECRET = "abt_0123456789abcdef_" + "s".repeat(64);

test("only loopback http addresses are accepted", () => {
  for (const good of ["http://127.0.0.1:7432", "http://localhost:1/", "http://[::1]:7432"]) {
    assert.doesNotThrow(() => new AgentBridgeClient({ baseUrl: good, token: SECRET }), good);
  }
  for (const bad of [
    "https://127.0.0.1:7432",
    "http://example.com:7432",
    "http://127.0.0.1",
    "http://127.0.0.1:7432/api",
    "http://10.0.0.1:7432",
    "http://user:pass@127.0.0.1:7432",
    "http://127.0.0.1:7432/?token=x",
    "not a url",
  ]) {
    assert.throws(
      () => new AgentBridgeClient({ baseUrl: bad, token: SECRET }),
      (error) => error instanceof AgentBridgeError && error.kind === "invalid_url",
      bad,
    );
  }
});

test("the token never shows when the client is printed or serialised", () => {
  const client = new AgentBridgeClient({ baseUrl: "http://127.0.0.1:7432", token: SECRET });
  assert.ok(!inspect(client).includes(SECRET));
  assert.ok(inspect(client).includes("<hidden>"));
  assert.ok(!JSON.stringify(client).includes(SECRET));
  assert.ok(!Object.keys(client).some((key) => String(client[key]).includes(SECRET)));
  for (const token of ["", " ", "a b", "a\nb"]) {
    assert.throws(() => new AgentBridgeClient({ baseUrl: "http://127.0.0.1:7432", token }));
  }
});

test("the environment names the address and token", () => {
  assert.throws(() => AgentBridgeClient.fromEnvironment({}), /AGENT_BRIDGE_URL/);
  assert.throws(
    () => AdapterClient.fromEnvironment({ AGENT_BRIDGE_URL: "http://127.0.0.1:1" }),
    /AGENT_BRIDGE_ADAPTER_TOKEN/,
  );
  const client = AgentBridgeClient.fromEnvironment({
    AGENT_BRIDGE_URL: "http://127.0.0.1:7432",
    AGENT_BRIDGE_TOKEN: SECRET,
  });
  assert.equal(client.baseUrl, "http://127.0.0.1:7432");
});

test("stream messages are read and unknown ones skipped", () => {
  const id = "0b7c8d3e-0000-4000-8000-000000000001";
  assert.deepEqual(parseFrame({ event: "ready", id: undefined, data: `{"after_id":"${id}"}` }), {
    type: "ready",
    after: id,
  });
  assert.deepEqual(parseFrame({ event: "ready", id: undefined, data: '{"after_id":null}' }), {
    type: "ready",
    after: null,
  });
  assert.deepEqual(
    parseFrame({ event: "resync_required", id: undefined, data: '{"reason":"retention_gap"}' }),
    { type: "resync_required", reason: "retention_gap" },
  );
  assert.deepEqual(parseFrame({ event: "token_expired", id: undefined, data: '{"reason":"expired"}' }), {
    type: "token_expired",
  });
  assert.deepEqual(parseFrame({ event: "too_slow", id: undefined, data: '{"reason":"consumer_too_slow"}' }), {
    type: "too_slow",
  });
  assert.equal(parseFrame({ event: "something_new", id: undefined, data: "{}" }), undefined);
  assert.throws(() => parseFrame({ event: "supervision_event", id: "1", data: `{"id":"${id}"}` }));
  assert.equal(parseFrame({ event: "supervision_event", id, data: `{"id":"${id}"}` }).event.id, id);
});

test("a stopped Agent Bridge is reported as unavailable", async () => {
  const client = new AgentBridgeClient({ baseUrl: "http://127.0.0.1:9", token: SECRET, timeoutMs: 2000 });
  await assert.rejects(client.info(), (error) => {
    assert.ok(error instanceof AgentBridgeError);
    assert.ok(["unavailable", "timeout"].includes(error.kind), error.kind);
    assert.ok(!error.message.includes(SECRET));
    return true;
  });
});
