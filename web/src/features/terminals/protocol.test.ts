import { describe, expect, it } from "vitest";

import { OutputSequencer, binaryString, chunkInput, decodeFrame, parseMessage } from "./protocol";

function outputFrame(offset: number, text: string): ArrayBuffer {
  const body = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(9 + body.byteLength);
  const view = new DataView(buffer);
  view.setUint8(0, 1);
  view.setBigUint64(1, BigInt(offset));
  new Uint8Array(buffer, 9).set(body);
  return buffer;
}

function snapshotFrame(sequence: number, cols: number, rows: number, text: string): ArrayBuffer {
  const body = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(13 + body.byteLength);
  const view = new DataView(buffer);
  view.setUint8(0, 2);
  view.setBigUint64(1, BigInt(sequence));
  view.setUint16(9, cols);
  view.setUint16(11, rows);
  new Uint8Array(buffer, 13).set(body);
  return buffer;
}

const text = (data: Uint8Array) => new TextDecoder().decode(data);

describe("decodeFrame", () => {
  it("reads output frames with their absolute offset", () => {
    const frame = decodeFrame(outputFrame(2 ** 40, "héllo"));
    expect(frame).toMatchObject({ kind: "output", offset: 2 ** 40 });
    expect(frame?.kind === "output" && text(frame.data)).toBe("héllo");
  });

  it("reads snapshot frames with their size", () => {
    const frame = decodeFrame(snapshotFrame(77, 132, 43, "\u001b[2J"));
    expect(frame).toMatchObject({ kind: "snapshot", sequence: 77, cols: 132, rows: 43 });
  });

  it("rejects truncated and unknown frames", () => {
    expect(decodeFrame(new ArrayBuffer(0))).toBeNull();
    expect(decodeFrame(new Uint8Array([1, 0, 0]).buffer)).toBeNull();
    expect(decodeFrame(new Uint8Array([9, 0, 0, 0, 0, 0, 0, 0, 0]).buffer)).toBeNull();
  });
});

describe("OutputSequencer", () => {
  it("ignores output until a snapshot sets the starting point", () => {
    const sequencer = new OutputSequencer();
    expect(sequencer.accept(0, new Uint8Array([1])).kind).toBe("duplicate");
  });

  it("writes contiguous output, drops replays and trims overlaps", () => {
    const sequencer = new OutputSequencer();
    sequencer.restart(10);
    const encode = (value: string) => new TextEncoder().encode(value);
    expect(sequencer.accept(10, encode("abc"))).toEqual({ kind: "write", data: encode("abc") });
    expect(sequencer.accept(10, encode("abc")).kind).toBe("duplicate");
    const overlap = sequencer.accept(12, encode("cdef"));
    expect(overlap.kind === "write" && text(overlap.data)).toBe("def");
    expect(sequencer.expected).toBe(16);
    expect(sequencer.accept(20, encode("x")).kind).toBe("gap");
  });
});

describe("input helpers", () => {
  it("splits large input into bounded chunks without losing bytes", () => {
    const bytes = new Uint8Array(200_000).map((_, index) => index % 251);
    const chunks = chunkInput(bytes);
    expect(chunks.length).toBe(4);
    expect(chunks.every((chunk) => chunk.byteLength <= 64 * 1024)).toBe(true);
    const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
    let at = 0;
    for (const chunk of chunks) {
      joined.set(chunk, at);
      at += chunk.byteLength;
    }
    expect(joined).toEqual(bytes);
  });

  it("converts xterm binary strings byte for byte", () => {
    expect(binaryString("\u001b[Mÿ\u0080")).toEqual(new Uint8Array([0x1b, 0x5b, 0x4d, 0xff, 0x80]));
  });

  it("only accepts known server messages", () => {
    expect(parseMessage('{"type":"control","controller":true}')).toEqual({
      type: "control",
      controller: true,
    });
    expect(parseMessage('{"type":"surprise"}')).toBeNull();
    expect(parseMessage("not json")).toBeNull();
  });
});
