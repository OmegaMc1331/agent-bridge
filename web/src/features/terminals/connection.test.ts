import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAuthToken } from "../../api/client";
import { type ConnectionState, HIDE_REPORT_DELAY, type TerminalSink, TerminalConnection } from "./connection";

class FakeSocket {
  static created: FakeSocket[] = [];
  readyState = 0;
  sent: (string | Uint8Array)[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly path: string;
  readonly token: string;

  constructor(path: string, token: string) {
    this.path = path;
    this.token = token;
    FakeSocket.created.push(this);
  }

  send(data: string | Uint8Array) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }

  open() {
    this.readyState = 1;
  }

  message(value: object) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }

  frame(buffer: ArrayBuffer) {
    this.onmessage?.({ data: buffer });
  }

  texts(): unknown[] {
    return this.sent
      .filter((item): item is string => typeof item === "string")
      .map((item) => JSON.parse(item));
  }
}

class FakeSink implements TerminalSink {
  cols = 80;
  rows = 24;
  log: string[] = [];
  private queue: { data: Uint8Array | string; callback?: () => void }[] = [];

  write(data: Uint8Array | string, callback?: () => void) {
    this.queue.push({ data, callback });
  }

  reset() {
    this.log.push("reset");
  }

  resize(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.log.push(`resize ${cols}x${rows}`);
  }

  get pending() {
    return this.queue.length;
  }

  flush() {
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      const value = typeof next.data === "string" ? next.data : new TextDecoder().decode(next.data);
      if (value) this.log.push(`write ${value}`);
      next.callback?.();
    }
  }
}

function frame(type: 1 | 2, position: number, value: string, cols = 80, rows = 24): ArrayBuffer {
  const body = new TextEncoder().encode(value);
  const header = type === 1 ? 9 : 13;
  const buffer = new ArrayBuffer(header + body.byteLength);
  const view = new DataView(buffer);
  view.setUint8(0, type);
  view.setBigUint64(1, BigInt(position));
  if (type === 2) {
    view.setUint16(9, cols);
    view.setUint16(11, rows);
  }
  new Uint8Array(buffer, header).set(body);
  return buffer;
}

function setup(options: { maxBacklog?: number } = {}) {
  const sink = new FakeSink();
  const states: ConnectionState[] = [];
  const connection = new TerminalConnection("session-1", sink, (state) => states.push(state), {
    ...options,
    socketFactory: (path, token) => new FakeSocket(path, token) as unknown as WebSocket,
  });
  connection.start();
  const socket = FakeSocket.created.at(-1);
  if (!socket) throw new Error("no socket");
  socket.open();
  return { sink, states, connection, socket };
}

function attach(socket: FakeSocket, controller: boolean, snapshot = "screen") {
  socket.message({
    type: "attached",
    client_id: 1,
    controller,
    status: "running",
    pid: 42,
    cols: 100,
    rows: 30,
  });
  socket.frame(frame(2, 5, snapshot, 100, 30));
}

beforeEach(() => {
  FakeSocket.created = [];
  setAuthToken("secret-token");
});

afterEach(() => {
  vi.useRealTimers();
  setAuthToken(null);
});

describe("TerminalConnection", () => {
  it("authenticates with the session path and token", () => {
    const { socket } = setup();
    expect(socket.path).toBe("/ws/v1/sessions/session-1");
    expect(socket.token).toBe("secret-token");
  });

  it("applies snapshots after earlier output and streams contiguous output once", () => {
    const { sink, socket, connection } = setup();
    attach(socket, true);
    socket.frame(frame(1, 5, "abc"));
    socket.frame(frame(1, 5, "abc"));
    socket.frame(frame(1, 7, "cde"));
    sink.flush();
    expect(sink.log).toEqual(["reset", "resize 100x30", "write screen", "write abc", "write de"]);
    expect(connection.snapshot).toMatchObject({ phase: "live", controller: true, cols: 100, rows: 30 });
  });

  it("orders resizes after the output that preceded them", () => {
    const { sink, socket } = setup();
    attach(socket, true);
    socket.frame(frame(1, 5, "before"));
    socket.message({ type: "resize", cols: 90, rows: 20 });
    socket.frame(frame(1, 11, "after"));
    sink.flush();
    expect(sink.log.slice(-3)).toEqual(["write before", "resize 90x20", "write after"]);
  });

  it("writes what a resize adds to the terminal before output that arrived after the resize", () => {
    const { sink, socket } = setup();
    const resize = sink.resize.bind(sink);
    sink.resize = (cols, rows) => {
      resize(cols, rows);
      sink.write("rows below");
    };
    attach(socket, true);
    sink.flush();
    socket.message({ type: "resize", cols: 100, rows: 45 });
    socket.frame(frame(1, 5, "repaint"));
    socket.message({ type: "resize", cols: 100, rows: 50 });
    socket.frame(frame(1, 12, "again"));
    sink.flush();
    expect(sink.log.slice(-6)).toEqual([
      "resize 100x45",
      "write rows below",
      "write repaint",
      "resize 100x50",
      "write rows below",
      "write again",
    ]);
  });

  it("only sends keystrokes and resizes while in control", () => {
    const { socket, connection } = setup();
    attach(socket, false);
    expect(connection.sendInput("ls\r")).toBe(false);
    connection.requestResize(120, 40);
    expect(socket.sent).toEqual([]);

    connection.takeControl();
    socket.message({ type: "control", controller: true });
    expect(connection.sendInput("ls\r")).toBe(true);
    connection.requestResize(120, 40);
    connection.requestResize(120, 40);
    const binary = socket.sent.filter((item) => typeof item !== "string");
    expect(binary.map((item) => new TextDecoder().decode(item as Uint8Array))).toEqual(["ls\r"]);
    expect(socket.texts()).toEqual([{ type: "take_control" }, { type: "resize", cols: 120, rows: 40 }]);
  });

  it("drops output it cannot keep up with and skips ahead once the terminal has drained", () => {
    const { sink, socket, connection } = setup({ maxBacklog: 8 });
    attach(socket, true);
    socket.frame(frame(1, 5, "0123456789"));
    socket.frame(frame(1, 15, "dropped"));
    socket.frame(frame(1, 22, "dropped too"));
    expect(socket.texts()).toEqual([]);
    sink.flush();
    expect(socket.texts()).toEqual([{ type: "resync" }]);
    socket.frame(frame(1, 33, "still dropped"));
    socket.frame(frame(2, 40, "latest screen", 100, 30));
    socket.frame(frame(1, 40, "tail"));
    socket.frame(frame(1, 44, " and more"));
    sink.flush();
    expect(sink.log.filter((entry) => entry.startsWith("write"))).toEqual([
      "write screen",
      "write 0123456789",
      "write latest screen",
      "write tail",
      "write  and more",
    ]);
    expect(socket.texts()).toEqual([{ type: "resync" }]);
    expect(connection.diagnostics()).toEqual({
      connects: 1,
      frames: 8,
      bytes: 73,
      snapshots: 2,
      skips: 1,
      resyncRequests: 1,
      offset: 53,
      backlog: 0,
      largestBacklog: 26,
      lastFrameAt: expect.any(Number) as number,
    });
  });

  it("requests a snapshot when output has a gap", () => {
    const { socket } = setup();
    attach(socket, true);
    socket.frame(frame(1, 50, "too far"));
    expect(socket.texts()).toEqual([{ type: "resync" }]);
  });

  it("stays closed after the session exits", () => {
    vi.useFakeTimers();
    const { socket, connection } = setup();
    attach(socket, true);
    socket.message({ type: "exit", status: "exited", exit_code: 3, exit_signal: null });
    socket.close();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.created).toHaveLength(1);
    expect(connection.snapshot).toMatchObject({ phase: "ended", exit: { exit_code: 3 } });
  });

  it("reconnects with backoff after an unexpected disconnect and restores from a snapshot", () => {
    vi.useFakeTimers();
    const { sink, socket, connection } = setup();
    attach(socket, true);
    socket.close();
    expect(connection.snapshot.phase).toBe("reconnecting");
    vi.advanceTimersByTime(249);
    expect(FakeSocket.created).toHaveLength(1);
    vi.advanceTimersByTime(1);
    const second = FakeSocket.created[1];
    expect(second).toBeDefined();
    second?.open();
    if (second) attach(second, true, "restored");
    sink.flush();
    expect(sink.log).toEqual(["reset", "resize 100x30", "write screen", "reset", "write restored"]);
    expect(connection.snapshot.phase).toBe("live");
  });

  it("tells the daemon whether it is on screen, again after reconnecting", () => {
    vi.useFakeTimers();
    const { socket, connection } = setup();
    connection.setVisible(true);
    expect(socket.texts()).toEqual([]);
    attach(socket, true);
    expect(socket.texts()).toEqual([{ type: "visibility", visible: true }]);
    connection.setVisible(false);
    connection.setVisible(false);
    expect(socket.texts()).toEqual([{ type: "visibility", visible: true }]);
    vi.advanceTimersByTime(HIDE_REPORT_DELAY);
    expect(socket.texts()).toEqual([
      { type: "visibility", visible: true },
      { type: "visibility", visible: false },
    ]);
    socket.close();
    vi.advanceTimersByTime(250);
    const second = FakeSocket.created[1];
    second?.open();
    if (second) attach(second, false);
    expect(second?.texts()).toEqual([{ type: "visibility", visible: false }]);
  });

  it("does not report a view that is remounted as hidden", () => {
    vi.useFakeTimers();
    const { socket, connection } = setup();
    connection.setVisible(true);
    attach(socket, true);
    connection.setVisible(false);
    vi.advanceTimersByTime(HIDE_REPORT_DELAY - 1);
    connection.setVisible(true);
    vi.advanceTimersByTime(HIDE_REPORT_DELAY);
    expect(socket.texts()).toEqual([{ type: "visibility", visible: true }]);
  });

  it("closes its socket when disposed", () => {
    const { socket, connection } = setup();
    connection.dispose();
    expect(socket.readyState).toBe(3);
    expect(FakeSocket.created).toHaveLength(1);
  });
});
