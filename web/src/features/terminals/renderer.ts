const SOFTWARE_RENDERERS = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE_RENDERERS.test(name);
}

export type ProbeContext = Pick<
  WebGL2RenderingContext,
  "isContextLost" | "getExtension" | "getParameter" | "RENDERER"
>;

/**
 * Whether terminals should be drawn without WebGL, judging by a context made to find out: there is no
 * WebGL 2, the context is lost from the start (WebKit hands out such a context when it cannot use the
 * graphics processor, as in a virtual machine), or it draws on the processor, where xterm.js's DOM
 * renderer costs far less.
 */
export function webglUnsuitable(context: ProbeContext | null): boolean {
  if (!context || context.isContextLost()) return true;
  const info = context.getExtension("WEBGL_debug_renderer_info");
  const name: unknown = context.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : context.RENDERER);
  return typeof name === "string" && isSoftwareRenderer(name);
}

let withoutWebgl: boolean | undefined;

export function drawWithoutWebgl(): boolean {
  if (withoutWebgl !== undefined) return withoutWebgl;
  withoutWebgl = false;
  try {
    const context = document.createElement("canvas").getContext("webgl2");
    withoutWebgl = webglUnsuitable(context);
    if (context && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    withoutWebgl = false;
  }
  return withoutWebgl;
}
