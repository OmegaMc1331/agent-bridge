#!/usr/bin/env node
// A synthetic agent that behaves the same way every time, with an adapter
// built in. It never reads files, runs commands or calls a model: it only
// shows how an agent reports what it does to Agent Bridge.
//
//   node agent.mjs           waits for you to type a request
//   node agent.mjs --auto    plays one turn by itself first
//
// Type a request and press Enter to start a turn. A request containing
// "deploy" asks for approval first; answer y or n. Type "exit" to quit.

import readline from "node:readline";

const env = process.env;
// Agent Bridge sets these for the sessions it launches with the adapter on.
const bridge = {
  url: env.AGENT_BRIDGE_URL,
  token: env.AGENT_BRIDGE_ADAPTER_TOKEN,
  adapter: env.AGENT_BRIDGE_ADAPTER,
  session: env.AGENT_BRIDGE_SESSION_ID,
  execution: env.AGENT_BRIDGE_EXECUTION_ID,
};
const reporting = bridge.url && bridge.token && bridge.adapter === "example-agent";
let sequence = Date.now() * 1000;

/**
 * Sends one event of the adapter protocol. It never throws and gives up
 * after two seconds: the agent must not depend on Agent Bridge.
 */
async function report(eventType, detail) {
  if (!reporting) return;
  sequence = Math.max(sequence + 1, Date.now() * 1000);
  const body = {
    protocol_version: "1.0",
    event_id: crypto.randomUUID(),
    source: bridge.adapter,
    session_id: bridge.session,
    execution_id: bridge.execution,
    event_type: eventType,
    occurred_at: Date.now(),
    sequence,
    payload: detail === undefined ? {} : { detail },
  };
  try {
    await fetch(`${bridge.url}/api/integrations/v1/agent-events`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bridge.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Agent Bridge stopped or the run ended: keep working without it.
  }
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const input = readline.createInterface({ input: process.stdin, terminal: false });
const lines = input[Symbol.asyncIterator]();
async function ask(prompt) {
  process.stdout.write(prompt);
  const line = await lines.next();
  return line.done ? undefined : line.value.trim();
}

async function turn(request) {
  await report("turn_started");
  console.log(`Working on: ${request}`);
  await pause(300);
  if (/deploy/i.test(request)) {
    await report("approval_requested", "command");
    const answer = auto ? (console.log("Run the deploy command? [y/n] y (auto)"), "y") : await ask("Run the deploy command? [y/n] ");
    if (answer === undefined) return false;
    const approved = answer.toLowerCase() === "y";
    await report("approval_resolved", approved ? "approved" : "denied");
    if (!approved) {
      console.log("Stopped: the command was not approved.");
      await report("turn_interrupted", "user");
      return true;
    }
    await pause(300);
  }
  console.log("Done.");
  await report("turn_completed");
  return true;
}

let auto = process.argv.includes("--auto");
console.log("Example agent (synthetic). It only reports what it does; it changes nothing.");
await report("agent_connected", "startup");
if (auto) {
  await turn("deploy the example");
  auto = false;
}
for (;;) {
  await report("input_requested", "prompt");
  const request = await ask("> ");
  if (request === undefined || request === "exit") break;
  if (request === "") continue;
  await report("input_received");
  if (!(await turn(request))) break;
}
await report("agent_disconnected", "exit");
input.close();
