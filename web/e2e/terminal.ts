import xtermHeadless from "@xterm/headless";
import type { Page } from "@playwright/test";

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
    const timer = setTimeout(() => socket.close(), settle);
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
      socket.send(new TextEncoder().encode(text));
      socket.close();
      typed();
    };
  });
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
