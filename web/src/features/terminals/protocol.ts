import type { SessionStatus } from "../../api/types";

export const FRAME_OUTPUT = 1;
export const FRAME_SNAPSHOT = 2;

export type Frame =
  | { kind: "output"; offset: number; data: Uint8Array }
  | { kind: "snapshot"; sequence: number; cols: number; rows: number; data: Uint8Array };

export function decodeFrame(buffer: ArrayBuffer): Frame | null {
  if (buffer.byteLength < 1) return null;
  const view = new DataView(buffer);
  const type = view.getUint8(0);
  if (type === FRAME_OUTPUT && buffer.byteLength >= 9) {
    return { kind: "output", offset: Number(view.getBigUint64(1)), data: new Uint8Array(buffer, 9) };
  }
  if (type === FRAME_SNAPSHOT && buffer.byteLength >= 13) {
    return {
      kind: "snapshot",
      sequence: Number(view.getBigUint64(1)),
      cols: view.getUint16(9),
      rows: view.getUint16(11),
      data: new Uint8Array(buffer, 13),
    };
  }
  return null;
}

export interface ExitInfo {
  status: SessionStatus;
  exit_code: number | null;
  exit_signal: string | null;
  error?: string | null;
}

export type ServerMessage =
  | {
      type: "attached";
      client_id: number | null;
      controller: boolean;
      status: SessionStatus;
      pid: number | null;
      cols: number;
      rows: number;
      heartbeat_ms?: number;
    }
  | { type: "control"; controller: boolean }
  | { type: "resize"; cols: number; rows: number }
  | { type: "status"; status: SessionStatus }
  | ({ type: "exit" } & ExitInfo)
  | { type: "error"; code: string; message: string }
  | { type: "pong" };

const MESSAGE_TYPES = new Set(["attached", "control", "resize", "status", "exit", "error", "pong"]);

export function parseMessage(text: string): ServerMessage | null {
  try {
    const value = JSON.parse(text) as { type?: unknown };
    if (value && typeof value.type === "string" && MESSAGE_TYPES.has(value.type)) {
      return value as ServerMessage;
    }
  } catch {
    return null;
  }
  return null;
}

export type Accepted = { kind: "write"; data: Uint8Array } | { kind: "duplicate" } | { kind: "gap" };

export class OutputSequencer {
  private next: number | null = null;

  get expected(): number | null {
    return this.next;
  }

  restart(sequence: number): void {
    this.next = sequence;
  }

  clear(): void {
    this.next = null;
  }

  accept(offset: number, data: Uint8Array): Accepted {
    if (this.next === null) return { kind: "duplicate" };
    const end = offset + data.byteLength;
    if (end <= this.next) return { kind: "duplicate" };
    if (offset > this.next) return { kind: "gap" };
    const fresh = offset === this.next ? data : data.subarray(this.next - offset);
    this.next = end;
    return { kind: "write", data: fresh };
  }
}

const INPUT_CHUNK = 64 * 1024;

export function chunkInput(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>[] {
  if (bytes.byteLength <= INPUT_CHUNK) return [bytes];
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let start = 0; start < bytes.byteLength; start += INPUT_CHUNK) {
    chunks.push(bytes.subarray(start, start + INPUT_CHUNK));
  }
  return chunks;
}

export function binaryString(data: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(data, (char) => char.charCodeAt(0) & 0xff);
}
