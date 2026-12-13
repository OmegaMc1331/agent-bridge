import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setAuthToken } from "../../api/client";
import {
  ATTACH_TIMEOUT,
  type ConnectionState,
  HEARTBEAT_INTERVAL,
  HIDE_REPORT_DELAY,
  OPEN_TIMEOUT,
  SYNC_TIMEOUT,
  type TerminalSink,
  TerminalConnection,
} from "./connection";

class FakeSocket {
  static created: FakeSocket[] = [];
  readyState = 0;
  sent: (string | Uint8Array)[] = [];
  onopen: (() => void) | null = null;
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
    this.onopen?.();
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

function live(): FakeSocket[] {
  return FakeSocket.created.filter((socket) => socket.readyState < 3);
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
      timeouts: 0,
      stage: "synchronized",
      frames: 8,
      bytes: 73,
      snapshots: 2,
      skips: 1,
      resyncRequests: 1,
      offset: 53,
      backlog: 0,
      largestBacklog: 26,
      lastFrameAt: expect.any(Number) as number,
      queued: 53,
      applied: 53,
      lastAppliedAt: expect.any(Number) as number,
      pending: 0,
      held: 0,
      snapshotAt: 40,
      resizes: 0,
      lastResize: null,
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

  it("speaks at the interval the daemon asks for, only on its current socket", () => {
    vi.useFakeTimers();
    const { socket, connection } = setup();
    socket.message({
      type: "attached",
      client_id: 1,
      controller: true,
      status: "running",
      pid: 42,
      cols: 100,
      rows: 30,
      heartbeat_ms: 4000,
    });
    socket.frame(frame(2, 5, "screen", 100, 30));
    vi.advanceTimersByTime(3999);
    expect(socket.texts()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(socket.texts()).toEqual([{ type: "ping" }]);
    vi.advanceTimersByTime(8000);
    expect(socket.texts()).toHaveLength(3);
    socket.close();
    vi.advanceTimersByTime(250);
    const second = FakeSocket.created[1];
    second?.open();
    if (second) attach(second, false);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL);
    expect(socket.texts()).toHaveLength(3);
    expect(second?.texts()).toEqual([{ type: "ping" }]);
    connection.dispose();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL * 3);
    expect(second?.texts()).toEqual([{ type: "ping" }]);
  });

  // RC3-07: xterm.js still runs the callbacks of writes it was given after the terminal is disposed.
  it("does nothing more to its terminal once disposed, whatever it had queued", () => {
    const { sink, socket, connection } = setup();
    attach(socket, true);
    socket.frame(frame(1, 5, "abc"));
    socket.message({ type: "resize", cols: 90, rows: 20 });
    socket.frame(frame(1, 8, "def"));
    connection.dispose();
    sink.flush();
    expect(sink.log).toEqual([]);
    expect(sink.pending).toBe(0);
  });

  it("closes its socket when disposed", () => {
    const { socket, connection } = setup();
    connection.dispose();
    expect(socket.readyState).toBe(3);
    expect(FakeSocket.created).toHaveLength(1);
  });
});

describe("TerminalConnection attempts", () => {
  function start() {
    vi.useFakeTimers();
    const sink = new FakeSink();
    const connection = new TerminalConnection("session-1", sink, () => undefined, {
      socketFactory: (path, token) => new FakeSocket(path, token) as unknown as WebSocket,
    });
    connection.start();
    return { sink, connection };
  }

  function latest(): FakeSocket {
    const socket = FakeSocket.created.at(-1);
    if (!socket) throw new Error("no socket");
    return socket;
  }

  it("gives up on a connection that never opens and tries again", () => {
    const { connection } = start();
    vi.advanceTimersByTime(OPEN_TIMEOUT - 1);
    expect(latest().readyState).toBe(0);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.created[0]?.readyState).toBe(3);
    expect(connection.snapshot.phase).toBe("reconnecting");
    expect(connection.diagnostics()).toMatchObject({ timeouts: 1, stage: null });
    vi.advanceTimersByTime(250);
    expect(FakeSocket.created).toHaveLength(2);
    expect(connection.diagnostics().stage).toBe("opening");
  });

  it("gives up on a connection that opens but is never attached", () => {
    const { connection } = start();
    latest().open();
    expect(connection.diagnostics().stage).toBe("attaching");
    vi.advanceTimersByTime(ATTACH_TIMEOUT);
    expect(FakeSocket.created[0]?.readyState).toBe(3);
    expect(connection.snapshot.phase).toBe("reconnecting");
    vi.advanceTimersByTime(250);
    expect(FakeSocket.created).toHaveLength(2);
  });

  it("gives up on an attached connection whose first screen never arrives", () => {
    const { connection } = start();
    latest().open();
    latest().message({
      type: "attached",
      client_id: 1,
      controller: true,
      status: "running",
      pid: 1,
      cols: 80,
      rows: 24,
    });
    expect(connection.diagnostics().stage).toBe("synchronizing");
    vi.advanceTimersByTime(SYNC_TIMEOUT - 1);
    expect(connection.snapshot.phase).toBe("live");
    vi.advanceTimersByTime(1);
    expect(connection.snapshot).toMatchObject({ phase: "reconnecting", controller: false });
    vi.advanceTimersByTime(250);
    const second = latest();
    second.open();
    attach(second, true);
    expect(connection.diagnostics()).toMatchObject({ stage: "synchronized", timeouts: 1 });
    vi.advanceTimersByTime(60_000);
    expect(live()).toEqual([second]);
    expect(connection.snapshot.phase).toBe("live");
  });

  it("ignores everything an attempt it replaced does later", () => {
    const { sink, connection } = start();
    const old = latest();
    const late = { open: old.onopen, message: old.onmessage, close: old.onclose };
    vi.advanceTimersByTime(OPEN_TIMEOUT + 250);
    const current = latest();
    expect(current).not.toBe(old);
    expect(old.onmessage).toBeNull();
    current.open();
    attach(current, false, "current");
    const json = (value: object) => ({ data: JSON.stringify(value) });
    late.open?.();
    late.message?.(
      json({
        type: "attached",
        client_id: 9,
        controller: true,
        status: "running",
        pid: 1,
        cols: 10,
        rows: 5,
      }),
    );
    late.message?.({ data: frame(2, 0, "stale", 10, 5) });
    late.message?.(json({ type: "exit", status: "exited", exit_code: 1, exit_signal: null }));
    late.close?.();
    sink.flush();
    expect(sink.log).toEqual(["reset", "resize 100x30", "write current"]);
    expect(connection.snapshot).toMatchObject({ phase: "live", controller: false, cols: 100 });
    expect(connection.sendInput("x")).toBe(false);
    expect(old.sent).toEqual([]);
    expect(live()).toEqual([current]);
  });

  it("restarting the daemon during an attempt ends in the session's real state", () => {
    const { sink, connection } = start();
    const first = latest();
    first.open();
    attach(first, true, "before");
    first.close();
    vi.advanceTimersByTime(250);
    latest().close();
    vi.advanceTimersByTime(500);
    const third = latest();
    third.open();
    third.message({
      type: "attached",
      client_id: null,
      controller: false,
      status: "interrupted",
      pid: null,
      cols: 100,
      rows: 30,
    });
    third.frame(frame(2, 9, "saved", 100, 30));
    third.message({ type: "exit", status: "interrupted", exit_code: null, exit_signal: null });
    third.close();
    vi.advanceTimersByTime(60_000);
    sink.flush();
    expect(FakeSocket.created).toHaveLength(3);
    expect(connection.snapshot).toMatchObject({ phase: "ended", status: "interrupted", controller: false });
    expect(sink.log.at(-1)).toBe("write saved");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts a fresh attempt when the page reaches the daemon again", () => {
    const { connection } = start();
    const first = latest();
    first.open();
    attach(first, true);
    connection.retryNow();
    expect(FakeSocket.created).toHaveLength(1);
    first.close();
    vi.advanceTimersByTime(250);
    const stuck = latest();
    connection.retryNow();
    expect(stuck.readyState).toBe(3);
    expect(FakeSocket.created).toHaveLength(3);
    expect(live()).toEqual([latest()]);
  });

  it("waits for a token instead of stopping", () => {
    setAuthToken(null);
    const { connection } = start();
    expect(FakeSocket.created).toHaveLength(0);
    expect(connection.snapshot.phase).toBe("reconnecting");
    setAuthToken("secret-token");
    vi.advanceTimersByTime(250);
    expect(FakeSocket.created).toHaveLength(1);
  });

  it("leaves no socket or timer behind when the view closes while reconnecting", () => {
    const { connection } = start();
    latest().open();
    latest().close();
    vi.advanceTimersByTime(250);
    connection.dispose();
    expect(live()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.created).toHaveLength(2);
  });

  it("keeps one socket and bounded delays over a hundred failed reconnections", () => {
    const { connection } = start();
    const faults = ["never opens", "never attached", "no first screen", "closed", "refused"] as const;
    let previous = FakeSocket.created.length;
    let longest = 0;
    for (let cycle = 0; cycle < 100; cycle += 1) {
      const socket = latest();
      const fault = faults[cycle % faults.length];
      if (fault === "never attached") socket.open();
      if (fault === "no first screen") {
        socket.open();
        socket.message({
          type: "attached",
          client_id: 1,
          controller: true,
          status: "running",
          pid: 1,
          cols: 80,
          rows: 24,
        });
      }
      if (fault === "closed") {
        socket.open();
        socket.close();
      }
      if (fault === "refused") socket.close();
      let waited = 0;
      while (FakeSocket.created.length === previous) {
        vi.advanceTimersByTime(50);
        waited += 50;
        expect(live().length).toBeLessThanOrEqual(1);
        expect(vi.getTimerCount()).toBeLessThanOrEqual(2);
        expect(waited).toBeLessThanOrEqual(SYNC_TIMEOUT + 5000);
      }
      longest = Math.max(longest, waited);
      previous = FakeSocket.created.length;
    }
    const last = latest();
    last.open();
    attach(last, true);
    expect(connection.snapshot.phase).toBe("live");
    expect(live()).toEqual([last]);
    expect(connection.diagnostics().connects).toBe(101);
    expect(longest).toBeLessThanOrEqual(SYNC_TIMEOUT + 5000);
  });
});
