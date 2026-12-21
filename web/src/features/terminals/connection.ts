import { authToken } from "../../api/client";
import { backoff, openSocket } from "../../api/socket";
import type { SessionStatus } from "../../api/types";
import {
  type ExitInfo,
  OutputSequencer,
  binaryString,
  chunkInput,
  decodeFrame,
  parseMessage,
} from "./protocol";

export interface TerminalSink {
  readonly cols: number;
  readonly rows: number;
  write(data: Uint8Array | string, callback?: () => void): void;
  reset(): void;
  resize(cols: number, rows: number): void;
}

export type ConnectionPhase = "connecting" | "live" | "reconnecting" | "ended";

export type AttemptStage = "opening" | "attaching" | "synchronizing" | "synchronized";

export interface ConnectionState {
  phase: ConnectionPhase;
  controller: boolean;
  status: SessionStatus | null;
  cols: number;
  rows: number;
  exit: ExitInfo | null;
  notice: string | null;
  restored: boolean;
}

export interface ConnectionDiagnostics {
  connects: number;
  timeouts: number;
  stage: AttemptStage | null;
  frames: number;
  bytes: number;
  snapshots: number;
  skips: number;
  resyncRequests: number;
  offset: number | null;
  backlog: number;
  largestBacklog: number;
  lastFrameAt: number | null;
  /** Where the output stands once everything handed to the terminal so far has been written. */
  queued: number | null;
  /** Where the output stands in what the terminal has finished writing. */
  applied: number | null;
  lastAppliedAt: number | null;
  /** Writes handed to the terminal and not yet finished, and writes held behind a reset or resize. */
  pending: number;
  held: number;
  /** The output's position at the last snapshot, and at the last resize with the size it gave. */
  snapshotAt: number | null;
  resizes: number;
  lastResize: { at: number | null; cols: number; rows: number } | null;
}

export interface ConnectionOptions {
  maxBacklog?: number;
  socketFactory?: (path: string, token: string) => WebSocket;
}

interface QueuedWrite {
  data: Uint8Array;
  after?: () => void;
  step: boolean;
  /** The output's position once this write is done, when it carries output. */
  end?: number;
}

const EMPTY = new Uint8Array(0);
const DEFAULT_BACKLOG = 4 * 1024 * 1024;
export const HIDE_REPORT_DELAY = 300;
export const OPEN_TIMEOUT = 5000;
export const ATTACH_TIMEOUT = 5000;
export const SYNC_TIMEOUT = 10_000;
export const HEARTBEAT_INTERVAL = 10_000;
const encoder = new TextEncoder();

export class TerminalConnection {
  private readonly sessionId: string;
  private readonly sink: TerminalSink;
  private readonly listener: (state: ConnectionState) => void;
  private readonly maxBacklog: number;
  private readonly socketFactory: (path: string, token: string) => WebSocket;
  private readonly sequencer = new OutputSequencer();
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private stage: AttemptStage | null = null;
  private attempt = 0;
  private disposed = false;
  private backlog = 0;
  private snapshotBacklog = 0;
  private skipping = false;
  private resyncRequested = false;
  private held: QueuedWrite[] | null = null;
  private requestedSize: { cols: number; rows: number } | null = null;
  private queued: number | null = null;
  private applied: number | null = null;
  private pending = 0;
  private visible: boolean | null = null;
  private reportedVisible: boolean | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private state: ConnectionState;
  private readonly counters = {
    connects: 0,
    timeouts: 0,
    frames: 0,
    bytes: 0,
    snapshots: 0,
    skips: 0,
    resyncRequests: 0,
    largestBacklog: 0,
    lastFrameAt: null as number | null,
    lastAppliedAt: null as number | null,
    snapshotAt: null as number | null,
    resizes: 0,
    lastResize: null as { at: number | null; cols: number; rows: number } | null,
  };

  constructor(
    sessionId: string,
    sink: TerminalSink,
    listener: (state: ConnectionState) => void,
    options: ConnectionOptions = {},
  ) {
    this.sessionId = sessionId;
    this.sink = sink;
    this.listener = listener;
    this.maxBacklog = options.maxBacklog ?? DEFAULT_BACKLOG;
    this.socketFactory = options.socketFactory ?? openSocket;
    this.state = {
      phase: "connecting",
      controller: false,
      status: null,
      cols: sink.cols,
      rows: sink.rows,
      exit: null,
      notice: null,
      restored: false,
    };
  }

  get snapshot(): ConnectionState {
    return this.state;
  }

  diagnostics(): ConnectionDiagnostics {
    return {
      ...this.counters,
      stage: this.stage,
      offset: this.sequencer.expected,
      backlog: this.backlog,
      queued: this.queued,
      applied: this.applied,
      pending: this.pending,
      held: this.held?.length ?? 0,
    };
  }

  start(): void {
    this.disposed = false;
    this.connect();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelRetry();
    this.cancelHideReport();
    this.abandon();
  }

  reconnect(): void {
    if (this.disposed) return;
    this.cancelRetry();
    this.abandon();
    this.attempt = 0;
    this.update({ phase: "connecting", exit: null, notice: null });
    this.connect();
  }

  /** Starts a fresh attempt at once when the view is still waiting to be reconnected, for when the page
   * has just reached the daemon again. */
  retryNow(): void {
    if (this.disposed || this.state.phase !== "reconnecting") return;
    this.cancelRetry();
    this.abandon();
    this.attempt = 0;
    this.connect();
  }

  /** Whether what is typed now reaches the program: this window controls the terminal and is connected. */
  get writable(): boolean {
    const { phase, controller } = this.state;
    return this.socket?.readyState === WebSocket.OPEN && phase === "live" && controller;
  }

  sendInput(data: string): boolean {
    return this.sendBytes(encoder.encode(data));
  }

  sendBinary(data: string): boolean {
    return this.sendBytes(binaryString(data));
  }

  takeControl(): void {
    this.sendText({ type: "take_control" });
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.cancelHideReport();
    if (visible) {
      this.reportVisibility();
      return;
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.reportVisibility();
    }, HIDE_REPORT_DELAY);
  }

  private cancelHideReport(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private reportVisibility(attaching = false): void {
    if (!attaching && this.state.phase !== "live") return;
    if (this.visible === null || this.reportedVisible === this.visible) return;
    this.reportedVisible = this.visible;
    this.sendText({ type: "visibility", visible: this.visible });
  }

  requestResize(cols: number, rows: number): void {
    if (!this.state.controller || this.state.phase !== "live") return;
    if (cols < 2 || rows < 1) return;
    const requested = this.requestedSize;
    if (requested && requested.cols === cols && requested.rows === rows) return;
    if (!requested && this.state.cols === cols && this.state.rows === rows) return;
    this.requestedSize = { cols, rows };
    this.sendText({ type: "resize", cols, rows });
  }

  private sendBytes(bytes: Uint8Array<ArrayBuffer>): boolean {
    const socket = this.socket;
    if (!socket || !this.writable) return false;
    for (const chunk of chunkInput(bytes)) socket.send(chunk);
    return true;
  }

  private sendText(message: object): void {
    const socket = this.socket;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private update(patch: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...patch };
    this.listener(this.state);
  }

  private connect(): void {
    if (this.disposed) return;
    this.abandon();
    const token = authToken();
    if (!token) {
      this.scheduleRetry();
      return;
    }
    const socket = this.socketFactory(`/ws/v1/sessions/${encodeURIComponent(this.sessionId)}`, token);
    this.socket = socket;
    this.counters.connects += 1;
    this.sequencer.clear();
    this.skipping = false;
    this.resyncRequested = false;
    this.requestedSize = null;
    this.reportedVisible = null;
    this.enter("opening", OPEN_TIMEOUT);
    // Every handler first checks that its socket is still the current one, so a replaced attempt can neither
    // change the view nor send anything.
    socket.onopen = () => {
      if (this.socket === socket) this.enter("attaching", ATTACH_TIMEOUT);
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data === "string") this.handleMessage(event.data);
      else if (event.data instanceof ArrayBuffer) this.handleFrame(event.data);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.abandon();
      this.scheduleRetry();
    };
  }

  private enter(stage: AttemptStage, timeout?: number): void {
    this.clearDeadline();
    this.stage = stage;
    if (timeout === undefined) return;
    const socket = this.socket;
    this.deadline = setTimeout(() => {
      this.deadline = null;
      if (!socket || this.socket !== socket) return;
      this.counters.timeouts += 1;
      this.abandon();
      this.scheduleRetry();
    }, timeout);
  }

  private clearDeadline(): void {
    if (this.deadline) clearTimeout(this.deadline);
    this.deadline = null;
  }

  private cancelRetry(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The daemon counts a client that stops speaking as unresponsive, so a live page says something at
   * least this often, from the same thread that handles the terminal. */
  private startHeartbeat(interval: number | undefined): void {
    this.stopHeartbeat();
    const socket = this.socket;
    this.heartbeat = setInterval(
      () => {
        if (this.socket === socket) this.sendText({ type: "ping" });
      },
      interval && interval > 0 ? interval : HEARTBEAT_INTERVAL,
    );
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private abandon(): void {
    this.clearDeadline();
    this.stopHeartbeat();
    this.stage = null;
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    if (socket.readyState <= WebSocket.OPEN) socket.close(1000);
  }

  private scheduleRetry(): void {
    if (this.disposed || this.state.phase === "ended") return;
    this.cancelRetry();
    this.update({ phase: "reconnecting", controller: false });
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, backoff(this.attempt++));
  }

  private handleMessage(text: string): void {
    const message = parseMessage(text);
    if (!message) return;
    switch (message.type) {
      case "attached":
        this.enter("synchronizing", SYNC_TIMEOUT);
        this.startHeartbeat(message.heartbeat_ms);
        this.reportedVisible = null;
        if (!this.hideTimer) this.reportVisibility(true);
        this.update({
          phase: "live",
          controller: message.controller,
          status: message.status,
          cols: message.cols,
          rows: message.rows,
          exit: null,
          notice: null,
        });
        break;
      case "control":
        this.requestedSize = null;
        this.update({ controller: message.controller });
        break;
      case "resize": {
        this.requestedSize = null;
        const at = this.queued;
        this.enqueueStep(() => {
          this.counters.resizes += 1;
          this.counters.lastResize = { at, cols: message.cols, rows: message.rows };
          if (this.sink.cols !== message.cols || this.sink.rows !== message.rows) {
            this.sink.resize(message.cols, message.rows);
          }
        });
        this.update({ cols: message.cols, rows: message.rows });
        break;
      }
      case "status":
        this.update({ status: message.status });
        break;
      case "exit":
        this.synchronized();
        this.update({
          phase: "ended",
          controller: false,
          status: message.status,
          exit: {
            status: message.status,
            exit_code: message.exit_code,
            exit_signal: message.exit_signal,
            error: message.error ?? null,
          },
        });
        break;
      case "error":
        this.update({ notice: message.message });
        break;
      case "pong":
        break;
    }
  }

  private handleFrame(buffer: ArrayBuffer): void {
    const frame = decodeFrame(buffer);
    if (!frame) return;
    this.counters.frames += 1;
    this.counters.bytes += frame.data.byteLength;
    this.counters.lastFrameAt = performance.now();
    if (frame.kind === "snapshot") {
      this.counters.snapshots += 1;
      if (this.stage === "synchronizing") this.synchronized();
      this.sequencer.restart(frame.sequence);
      this.skipping = false;
      this.resyncRequested = false;
      const { cols, rows, data } = frame;
      this.enqueueStep(() => {
        this.sink.reset();
        if (this.sink.cols !== cols || this.sink.rows !== rows) this.sink.resize(cols, rows);
      });
      const size = data.byteLength;
      this.snapshotBacklog += size;
      this.counters.snapshotAt = frame.sequence;
      this.enqueue(
        data,
        () => {
          this.snapshotBacklog -= size;
        },
        frame.sequence,
      );
      this.update({ cols, rows, restored: true });
      return;
    }
    if (this.skipping) return;
    const accepted = this.sequencer.accept(frame.offset, frame.data);
    if (accepted.kind === "write") {
      if (this.backlog - this.snapshotBacklog > this.maxBacklog) {
        this.skipAhead();
        return;
      }
      this.enqueue(accepted.data, undefined, this.sequencer.expected ?? undefined);
    } else if (accepted.kind === "gap") {
      this.skipAhead();
    }
  }

  private synchronized(): void {
    this.attempt = 0;
    this.enter("synchronized");
  }

  private skipAhead(): void {
    if (!this.skipping) this.counters.skips += 1;
    this.skipping = true;
    this.requestResyncWhenDrained();
  }

  private requestResyncWhenDrained(): void {
    if (!this.skipping || this.resyncRequested) return;
    if (this.backlog > this.maxBacklog / 4) return;
    this.resyncRequested = true;
    this.counters.resyncRequests += 1;
    this.sendText({ type: "resync" });
  }

  private enqueue(data: Uint8Array, after?: () => void, end?: number): void {
    this.backlog += data.byteLength;
    this.counters.largestBacklog = Math.max(this.counters.largestBacklog, this.backlog);
    if (end !== undefined) this.queued = end;
    this.push({ data, after, step: false, end });
  }

  private enqueueStep(step: () => void): void {
    this.push({ data: EMPTY, after: step, step: true });
  }

  private push(write: QueuedWrite): void {
    if (this.held) this.held.push(write);
    else this.write(write);
  }

  private write(write: QueuedWrite): void {
    if (write.step) this.held = [];
    const size = write.data.byteLength;
    this.pending += 1;
    this.sink.write(write.data, () => {
      // xterm.js still runs this once the terminal is disposed: a closed view's queued steps and held
      // writes must not reach it (RC3-07).
      if (this.disposed) return;
      this.pending -= 1;
      this.backlog -= size;
      if (write.end !== undefined) {
        this.applied = write.end;
        this.counters.lastAppliedAt = performance.now();
      }
      write.after?.();
      if (write.step) this.release();
      this.requestResyncWhenDrained();
    });
  }

  private release(): void {
    const held = this.held ?? [];
    this.held = null;
    while (held.length > 0 && !this.held) {
      const next = held.shift();
      if (next) this.write(next);
    }
    if (this.held) this.held = held;
  }
}
