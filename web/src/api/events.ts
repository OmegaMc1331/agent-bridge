import { api, authToken } from "./client";
import { backoff, openSocket } from "./socket";
import type { ServerEvent } from "./types";

export interface EventStreamHandlers {
  onOpen(): void;
  onEvent(event: ServerEvent): void;
  onClose(shutdown: boolean): void;
}

const SHUTDOWN_RETRY = 2000;

export class EventStream {
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private stopped = false;
  private shutdown = false;
  private readonly handlers: EventStreamHandlers;

  constructor(handlers: EventStreamHandlers) {
    this.handlers = handlers;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000);
  }

  private connect(): void {
    const token = authToken();
    if (this.stopped || !token) return;
    const socket = openSocket("/ws/v1/events", token);
    this.socket = socket;
    let opened = false;
    socket.onopen = () => {
      opened = true;
      this.attempt = 0;
      this.shutdown = false;
      this.handlers.onOpen();
    };
    socket.onmessage = (message) => {
      if (typeof message.data !== "string") return;
      let event: ServerEvent;
      try {
        event = JSON.parse(message.data) as ServerEvent;
      } catch {
        return;
      }
      if (event.type === "shutdown") this.shutdown = true;
      this.handlers.onEvent(event);
    };
    socket.onclose = () => {
      if (this.socket !== socket || this.stopped) return;
      this.socket = null;
      this.handlers.onClose(this.shutdown);
      this.scheduleReconnect(opened);
    };
  }

  private scheduleReconnect(wasOpen: boolean): void {
    const delay = this.shutdown ? SHUTDOWN_RETRY : backoff(this.attempt++);
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.stopped) return;
      if (!wasOpen) {
        try {
          await api.status();
        } catch {
          if (this.stopped || !authToken()) return;
        }
      }
      this.connect();
    }, delay);
  }
}
