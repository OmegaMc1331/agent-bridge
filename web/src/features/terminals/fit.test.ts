import type { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it } from "vitest";

import { cellSize, proposeSize } from "./fit";

const hosts: HTMLElement[] = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

function terminal(cols: number, device: { width: number; height: number }, ratio = 1) {
  const host = document.createElement("div");
  host.style.width = "1250px";
  host.style.height = "765px";
  const element = document.createElement("div");
  host.appendChild(element);
  document.body.appendChild(host);
  hosts.push(host);
  const canvas = Math.round((device.width * cols) / ratio);
  return {
    element,
    cols,
    options: { scrollback: 5000 },
    _core: {
      _renderService: {
        dimensions: {
          device: { cell: device },
          css: { cell: { width: canvas / cols, height: device.height / ratio } },
        },
      },
    },
  } as unknown as Terminal;
}

describe("terminal fit", () => {
  it("proposes the same size whatever the terminal's current width", () => {
    const cell = { width: 8.4, height: 17 };
    const sizes = [80, 100, 146, 147, 148].map((cols) => proposeSize(terminal(cols, cell)));
    expect(new Set(sizes.map((size) => `${size?.cols}x${size?.rows}`))).toEqual(new Set(["147x45"]));
  });

  it("measures cells in CSS pixels on a scaled display", () => {
    expect(cellSize(terminal(100, { width: 10.5, height: 21 }), 1.25)).toEqual({ width: 8.4, height: 16.8 });
  });

  it("proposes nothing before the terminal is rendered", () => {
    expect(proposeSize(terminal(100, { width: 0, height: 0 }))).toBeNull();
  });
});
