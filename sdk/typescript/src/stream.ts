import type { AgentBridgeClient, EventFilter } from "./client.js";
import { AgentBridgeError, filterQuery, transportError } from "./client.js";
import type { SupervisionEvent } from "./models.js";

/** No line for this long, heartbeats included, means the connection is gone. */
const SILENCE_MS = 45_000;
const CONNECT_MS = 10_000;

export type StreamItem =
  | { type: "ready"; after: number }
  | { type: "event"; event: SupervisionEvent }
  | { type: "resync_required"; reason: string; oldest: number | null; latest: number }
  | { type: "token_revoked" }
  | { type: "shutdown" };

interface Frame {
  event: string;
  id: string | undefined;
  data: string;
}

export function parseFrame(frame: Frame): StreamItem | undefined {
  const value = frame.data === "" ? {} : (JSON.parse(frame.data) as Record<string, unknown>);
  switch (frame.event) {
    case "ready":
      return { type: "ready", after: typeof value.after === "number" ? value.after : 0 };
    case "supervision_event": {
      const event = value as unknown as SupervisionEvent;
      if (frame.id === undefined || Number(frame.id) !== event.sequence) {
        throw new AgentBridgeError("protocol", "an event id does not match its sequence");
      }
      return { type: "event", event };
    }
    case "resync_required":
      return {
        type: "resync_required",
        reason: typeof value.reason === "string" ? value.reason : "unknown",
        oldest: typeof value.oldest === "number" ? value.oldest : null,
        latest: typeof value.latest === "number" ? value.latest : 0,
      };
    case "token_revoked":
      return { type: "token_revoked" };
    case "shutdown":
      return { type: "shutdown" };
    default:
      // A later minor version may add notices; they are skipped.
      return undefined;
  }
}

/** A followed event stream. Iterate it with `for await`, or call `next()`. */
export class Subscription implements AsyncIterable<StreamItem> {
  #client: AgentBridgeClient;
  #filter: EventFilter;
  #signal: AbortSignal | undefined;
  #controller: AbortController | undefined;
  #reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #decoder = new TextDecoder();
  #buffer = "";
  #frame: Frame = { event: "", id: undefined, data: "" };
  #ended = false;
  /** The sequence of the last event received, to resume from. */
  lastSequence: number | undefined;

  /** @internal */
  constructor(client: AgentBridgeClient, filter: EventFilter, after: number | undefined, signal: AbortSignal | undefined) {
    this.#client = client;
    this.#filter = filter;
    this.#signal = signal;
    this.lastSequence = after;
  }

  /** Opens the stream again, resuming after the last event received. */
  async reconnect(): Promise<void> {
    this.close();
    const query = filterQuery(this.#filter);
    if (this.lastSequence !== undefined) query.push(["after", String(this.lastSequence)]);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    this.#signal?.addEventListener("abort", onAbort, { once: true });
    const connecting = setTimeout(() => controller.abort(), CONNECT_MS);
    let response: Response;
    try {
      response = await fetch(this.#client.url("/events/stream", query), {
        headers: this.#client.headers("text/event-stream"),
        redirect: "error",
        signal: controller.signal,
      });
    } catch (error) {
      throw transportError(error, !this.#signal?.aborted && controller.signal.aborted);
    } finally {
      clearTimeout(connecting);
    }
    if (!response.ok || response.body === null) {
      let code = "unknown";
      let message = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: { code?: string; message?: string } };
        code = body.error?.code ?? code;
        message = body.error?.message ?? message;
      } catch {
        // Not JSON.
      }
      const retry = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
      const kind =
        response.status === 401
          ? "unauthorized"
          : response.status === 403
            ? "forbidden"
            : response.status === 429
              ? "rate_limited"
              : response.status >= 500
                ? "server"
                : "rejected";
      throw new AgentBridgeError(kind, `${message} (${code})`, {
        status: response.status,
        code,
        ...(Number.isFinite(retry) ? { retryAfter: retry } : {}),
      });
    }
    this.#controller = controller;
    this.#reader = response.body.getReader();
    this.#buffer = "";
    this.#frame = { event: "", id: undefined, data: "" };
    this.#ended = false;
  }

  /** Stops following. */
  close(): void {
    this.#controller?.abort();
    this.#controller = undefined;
    this.#reader = undefined;
    this.#ended = true;
  }

  async #read(): Promise<string | undefined> {
    const reader = this.#reader;
    if (reader === undefined) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<"silence">((resolve) => {
      timer = setTimeout(() => resolve("silence"), SILENCE_MS);
    });
    try {
      const result = await Promise.race([reader.read(), silence]);
      if (result === "silence") {
        this.close();
        throw new AgentBridgeError("timeout", "the event stream went silent");
      }
      if (result.done) return undefined;
      return this.#decoder.decode(result.value, { stream: true });
    } catch (error) {
      if (error instanceof AgentBridgeError) throw error;
      if (this.#signal?.aborted) {
        throw new AgentBridgeError("aborted", "the subscription was cancelled");
      }
      throw new AgentBridgeError("unavailable", "the event stream was cut");
    } finally {
      clearTimeout(timer);
    }
  }

  /** The next item; `undefined` once the stream has ended normally. */
  async next(): Promise<StreamItem | undefined> {
    for (;;) {
      if (this.#ended && this.#buffer === "") return undefined;
      const newline = this.#buffer.indexOf("\n");
      if (newline === -1) {
        if (this.#ended) return undefined;
        const chunk = await this.#read();
        if (chunk === undefined) {
          this.#ended = true;
          this.#reader = undefined;
          throw new AgentBridgeError("unavailable", "the event stream closed");
        }
        this.#buffer += chunk;
        continue;
      }
      const line = this.#buffer.slice(0, newline).replace(/\r$/, "");
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line.startsWith(":")) continue;
      if (line === "") {
        const frame = this.#frame;
        this.#frame = { event: "", id: undefined, data: "" };
        if (frame.event === "" && frame.data === "") continue;
        let item: StreamItem | undefined;
        try {
          item = parseFrame(frame);
        } catch (error) {
          this.close();
          throw error instanceof AgentBridgeError
            ? error
            : new AgentBridgeError("protocol", "a stream message is not JSON");
        }
        if (item === undefined) continue;
        if (item.type === "event") this.lastSequence = item.event.sequence;
        if (item.type === "ready" && this.lastSequence === undefined) this.lastSequence = item.after;
        if (item.type === "resync_required") this.lastSequence = item.latest;
        if (item.type === "token_revoked" || item.type === "shutdown") {
          this.close();
          this.#buffer = "";
        }
        return item;
      }
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") this.#frame.event = value;
      else if (field === "id") this.#frame.id = value;
      else if (field === "data") this.#frame.data += value;
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<StreamItem, void, undefined> {
    try {
      for (;;) {
        const item = await this.next();
        if (item === undefined) return;
        yield item;
      }
    } finally {
      this.close();
    }
  }
}
