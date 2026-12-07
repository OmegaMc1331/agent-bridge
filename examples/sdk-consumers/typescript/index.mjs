// @ts-check
// Reads Agent Bridge through the TypeScript SDK and prints what it saw as
// JSON. Takes AGENT_BRIDGE_URL and AGENT_BRIDGE_TOKEN from the environment.
import { AgentBridgeClient, AgentBridgeError } from "@agent-bridge/sdk";

const client = AgentBridgeClient.fromEnvironment();
const info = await client.checkCompatible();
const sessions = await client.sessions();
const page = await client.events({}, { latest: true }, 10);
const subscription = await client.subscribe();
const first = await subscription.next();
subscription.close();
let refused = "allowed";
try {
  await client.projects();
} catch (error) {
  refused = error instanceof AgentBridgeError ? (error.code ?? error.kind) : String(error);
}
console.log(
  JSON.stringify({
    sdk: "typescript",
    product_version: info.product_version,
    api_version: info.api_version,
    sessions: sessions.map((session) => session.name),
    events: page.events.length,
    ready: first?.type === "ready",
    projects: refused,
  }),
);
