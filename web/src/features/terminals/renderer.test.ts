import { describe, expect, it } from "vitest";

import { type ProbeContext, isSoftwareRenderer, webglUnsuitable } from "./renderer";

describe("isSoftwareRenderer", () => {
  it("recognises renderers that draw on the processor", () => {
    for (const name of [
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
      "Google SwiftShader",
      "llvmpipe (LLVM 15.0.7, 256 bits)",
      "softpipe",
      "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Software Rasterizer",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(true);
    }
  });

  it("keeps graphics processors", () => {
    for (const name of [
      "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Apple M2",
      "Mesa Intel(R) UHD Graphics 620 (KBL GT2)",
      "AMD Radeon Pro 5500M OpenGL Engine",
      "WebKit WebGL",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(false);
    }
  });
});

function probe(lost: boolean, renderer: string | null): ProbeContext {
  return {
    RENDERER: 0x1f01,
    isContextLost: () => lost,
    getExtension: () => null,
    getParameter: () => renderer,
  } as unknown as ProbeContext;
}

describe("webglUnsuitable", () => {
  it("draws without WebGL when there is none, when the context is lost from the start, or on the processor", () => {
    expect(webglUnsuitable(null)).toBe(true);
    expect(webglUnsuitable(probe(true, null))).toBe(true);
    expect(webglUnsuitable(probe(false, "llvmpipe (LLVM 15.0.7, 256 bits)"))).toBe(true);
  });

  it("uses WebGL on a graphics processor, or when the renderer is not named", () => {
    expect(webglUnsuitable(probe(false, "Apple M2"))).toBe(false);
    expect(webglUnsuitable(probe(false, null))).toBe(false);
  });
});
