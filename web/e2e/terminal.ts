import xtermHeadless from "@xterm/headless";
import type { Page } from "@playwright/test";

import { resizeKeepingHistory } from "../src/features/terminals/sink";
import { state } from "./env";

const { Terminal } = xtermHeadless;

export async function browserToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => window.localStorage.getItem("agent-bridge.token"));
  if (!token) throw new Error("the page is not signed in");
  return token;
}

export async function screenText(token: string, sessionId: string, settle = 400): Promise<string> {
  const { port } = state();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, [
    "agent-bridge.v1",
    `auth.${token}`,
  ]);
  socket.binaryType = "arraybuffer";
  const terminal = new Terminal({ cols: 200, rows: 60, allowProposedApi: true });
  const writes: Promise<void>[] = [];
  const write = (data: Uint8Array | string) =>
    writes.push(new Promise<void>((done) => terminal.write(data, () => done())));
  await new Promise<void>((resolveRead, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    socket.onopen = () => {
      timer = setTimeout(() => socket.close(), settle);
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("terminal socket failed"));
    };
    socket.onclose = () => {
      clearTimeout(timer);
      resolveRead();
    };
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        const message = JSON.parse(event.data) as { type: string; cols?: number; rows?: number };
        if (message.type === "resize" && message.cols && message.rows) {
          const { cols, rows } = message;
          writes.push(
            new Promise<void>((done) =>
              terminal.write("", () => {
                terminal.resize(cols, rows);
                done();
              }),
            ),
          );
        }
        return;
      }
      const view = new DataView(event.data as ArrayBuffer);
      const type = view.getUint8(0);
      if (type === 2) {
        const cols = view.getUint16(9);
        const rows = view.getUint16(11);
        writes.push(
          new Promise<void>((done) =>
            terminal.write("", () => {
              terminal.reset();
              terminal.resize(cols, rows);
              done();
            }),
          ),
        );
        write(new Uint8Array(event.data as ArrayBuffer, 13));
      } else if (type === 1) {
        write(new Uint8Array(event.data as ArrayBuffer, 9));
      }
    };
  });
  await Promise.all(writes);
  const buffer = terminal.buffer.active;
  const lines: string[] = [];
  for (let index = 0; index < buffer.length; index++) {
    lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
  }
  terminal.dispose();
  return lines.join("\n");
}

export async function typeInto(token: string, sessionId: string, text: string): Promise<void> {
  const { port } = state();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, [
    "agent-bridge.v1",
    `auth.${token}`,
  ]);
  await new Promise<void>((typed, reject) => {
    socket.onerror = () => reject(new Error("terminal socket failed"));
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      const message = JSON.parse(event.data) as { type: string; controller?: boolean };
      if (message.type !== "attached") return;
      if (!message.controller) {
        socket.close();
        reject(new Error("another client controls this session"));
        return;
      }
      socket.send(JSON.stringify({ type: "visibility", visible: false }));
      socket.send(new TextEncoder().encode(text));
      socket.close();
      typed();
    };
  });
}

export interface Observer {
  readonly size: () => { cols: number; rows: number };
  /** Where the session's output stands for this connection: the offset after the last byte received. */
  readonly offset: () => number;
  /** Each resize this connection was told of, with where the output stood when it came. */
  readonly resizes: () => { at: number; cols: number; rows: number }[];
  readonly quietSince: () => number;
  readonly viewport: () => Promise<string[]>;
  readonly type: (text: string) => void;
  readonly close: () => void;
}

export async function observe(token: string, sessionId: string): Promise<Observer> {
  const { port } = state();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/sessions/${sessionId}`, [
    "agent-bridge.v1",
    `auth.${token}`,
  ]);
  socket.binaryType = "arraybuffer";
  const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 100_000, allowProposedApi: true });
  let pending: Promise<void> = Promise.resolve();
  let lastOutput = Date.now();
  let end = 0;
  const resizes: { at: number; cols: number; rows: number }[] = [];
  const queue = (step: (done: () => void) => void) => {
    pending = pending.then(() => new Promise<void>((done) => step(done)));
  };
  const resize = (cols: number, rows: number, reset: boolean) =>
    queue((done) =>
      terminal.write("", () => {
        if (reset) terminal.reset();
        resizeKeepingHistory(terminal, cols, rows);
        done();
      }),
    );
  const write = (data: Uint8Array) => {
    lastOutput = Date.now();
    queue((done) => terminal.write(data, done));
  };
  await new Promise<void>((attached, reject) => {
    socket.onerror = () => reject(new Error("terminal socket failed"));
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        const message = JSON.parse(event.data) as { type: string; cols?: number; rows?: number };
        if (message.type === "attached") {
          socket.send(JSON.stringify({ type: "visibility", visible: false }));
          attached();
        } else if (message.type === "resize" && message.cols && message.rows) {
          lastOutput = Date.now();
          resizes.push({ at: end, cols: message.cols, rows: message.rows });
          resize(message.cols, message.rows, false);
        }
        return;
      }
      const view = new DataView(event.data as ArrayBuffer);
      const type = view.getUint8(0);
      if (type === 2) {
        end = Math.max(end, Number(view.getBigUint64(1)));
        resize(view.getUint16(9), view.getUint16(11), true);
        write(new Uint8Array(event.data as ArrayBuffer, 13));
      } else if (type === 1) {
        end = Math.max(end, Number(view.getBigUint64(1)) + view.byteLength - 9);
        write(new Uint8Array(event.data as ArrayBuffer, 9));
      }
    };
  });
  return {
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    offset: () => end,
    resizes: () => [...resizes],
    quietSince: () => lastOutput,
    viewport: async () => {
      await pending;
      await new Promise<void>((done) => terminal.write("", done));
      const buffer = terminal.buffer.active;
      const rows: string[] = [];
      for (let index = 0; index < terminal.rows; index++) {
        rows.push(
          (buffer.getLine(buffer.baseY + index)?.translateToString(true, 0, terminal.cols) ?? "").trimEnd(),
        );
      }
      return rows;
    },
    type: (text: string) => socket.send(new TextEncoder().encode(text)),
    close: () => {
      socket.close();
      terminal.dispose();
    },
  };
}

export async function waitForOutput(
  token: string,
  sessionId: string,
  text: string,
  timeout = 15_000,
): Promise<void> {
  const { port } = state();
  const deadline = Date.now() + timeout;
  let last = "";
  while (Date.now() < deadline) {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/v1/sessions/${sessionId}/export?format=text&scope=all`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    last = await response.text();
    if (response.ok && last.includes(text)) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  throw new Error(`the output never contained ${JSON.stringify(text)}; it ended with:\n${last.slice(-2000)}`);
}

export async function waitForScreen(
  token: string,
  sessionId: string,
  predicate: (text: string) => boolean,
  timeout = 15_000,
): Promise<string> {
  const deadline = Date.now() + timeout;
  let last = "";
  while (Date.now() < deadline) {
    last = await screenText(token, sessionId);
    if (predicate(last)) return last;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  throw new Error(`terminal never matched; last screen:\n${last}`);
}
