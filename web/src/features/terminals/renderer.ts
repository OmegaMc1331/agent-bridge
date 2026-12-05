const SOFTWARE_RENDERERS = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE_RENDERERS.test(name);
}

let softwareWebgl: boolean | undefined;

export function webglIsSoftware(): boolean {
  if (softwareWebgl !== undefined) return softwareWebgl;
  softwareWebgl = false;
  try {
    const context = document.createElement("canvas").getContext("webgl2");
    if (context) {
      const info = context.getExtension("WEBGL_debug_renderer_info");
      const name: unknown = context.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : context.RENDERER);
      softwareWebgl = typeof name === "string" && isSoftwareRenderer(name);
      context.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    softwareWebgl = false;
  }
  return softwareWebgl;
}
