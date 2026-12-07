import { AgentBridgeClient, AgentBridgeError } from "./client.js";
import type { Receipt } from "./models.js";

export const PROTOCOL_VERSION = "1.0";

/**
 * One event of the adapter protocol. `detail` takes one of the values the
 * capabilities list for the event type, never free text.
 */
export interface AgentEvent {
  eventType: string;
  detail?: string;
  /** Only for `agent_state_changed`. */
  state?: string;
}

export interface AdapterOptions {
  client: AgentBridgeClient;
  adapter: string;
  sessionId: string;
  executionId: string;
}

/**
 * Reports what an agent is doing for the run Agent Bridge launched it in.
 * The credential works for that run only.
 */
export class AdapterClient {
  readonly adapter: string;
  readonly sessionId: string;
  readonly executionId: string;
  readonly #client: AgentBridgeClient;
  #sequence = Date.now() * 1000;

  constructor(options: AdapterOptions) {
    this.#client = options.client;
    this.adapter = options.adapter;
    this.sessionId = options.sessionId;
    this.executionId = options.executionId;
  }

  /**
   * Reads `AGENT_BRIDGE_URL`, `AGENT_BRIDGE_ADAPTER_TOKEN`,
   * `AGENT_BRIDGE_ADAPTER`, `AGENT_BRIDGE_SESSION_ID` and
   * `AGENT_BRIDGE_EXECUTION_ID`. Requests time out after two seconds so a
   * stopped Agent Bridge never holds up the agent.
   */
  static fromEnvironment(env: Record<string, string | undefined> = process.env): AdapterClient {
    const read = (name: string): string => {
      const value = env[name];
      if (!value) {
        throw new AgentBridgeError(
          "invalid_input",
          `${name} is not set; was this program started by Agent Bridge with an adapter turned on?`,
        );
      }
      return value;
    };
    const client = new AgentBridgeClient({
      baseUrl: read("AGENT_BRIDGE_URL"),
      token: read("AGENT_BRIDGE_ADAPTER_TOKEN"),
      timeoutMs: 2_000,
    });
    return new AdapterClient({
      client,
      adapter: read("AGENT_BRIDGE_ADAPTER"),
      sessionId: read("AGENT_BRIDGE_SESSION_ID"),
      executionId: read("AGENT_BRIDGE_EXECUTION_ID"),
    });
  }

  /**
   * Sends one event. Pass the same `eventId` and `sequence` to resend an
   * event after an error: Agent Bridge answers `duplicate` if it has it.
   */
  send(
    event: AgentEvent,
    options: { eventId?: string; sequence?: number | null; signal?: AbortSignal } = {},
  ): Promise<Receipt> {
    const payload: Record<string, string> = {};
    if (event.detail !== undefined) payload.detail = event.detail;
    if (event.state !== undefined) payload.state = event.state;
    let sequence = options.sequence;
    if (sequence === undefined) {
      this.#sequence = Math.max(this.#sequence + 1, Date.now() * 1000);
      sequence = this.#sequence;
    }
    const body: Record<string, unknown> = {
      protocol_version: PROTOCOL_VERSION,
      event_id: options.eventId ?? crypto.randomUUID(),
      source: this.adapter,
      session_id: this.sessionId,
      execution_id: this.executionId,
      event_type: event.eventType,
      occurred_at: Date.now(),
      payload,
    };
    if (sequence !== null) body.sequence = sequence;
    return this.#client.postAgentEvent(body, options.signal ? { signal: options.signal } : {});
  }
}
