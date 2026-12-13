import type { BrowserContext, ConsoleMessage } from "@playwright/test";

/** A console error with the place it came from, so that a failure names its source. */
export function consoleReport(message: ConsoleMessage): string {
  const { url, lineNumber, columnNumber } = message.location();
  return url ? `${message.text()} (${url}:${String(lineNumber)}:${String(columnNumber)})` : message.text();
}

/** An uncaught error or rejection with the first frame of its stack, when it has one. */
export function errorReport(error: Error): string {
  const frame = error.stack
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && line !== error.message && !line.startsWith(`${error.name}:`));
  return frame ? `${error.name}: ${error.message} (${frame})` : `${error.name}: ${error.message}`;
}

/**
 * WebKit writes "WebGL: context lost." to the console itself when it hands the page a WebGL context that is
 * lost from the start, as it does on the hosted macOS runners, whose graphics processor it cannot use. The
 * interface makes one context to find out whether WebGL works and then draws terminals without it, which
 * `workspace.spec.ts` checks; a context lost later would come with xterm.js's own reports.
 */
export function isWebglLostReport(message: ConsoleMessage): boolean {
  return message.text() === "WebGL: context lost.";
}

/** WebKit's console error for a WebGL object deleted through a context that did not make it. */
export const STALE_DELETE_REPORT = "WebGL: INVALID_OPERATION: delete: object does not belong to this context";

/**
 * When the browser gives a terminal back a WebGL context it had lost, xterm.js 6.0.0 makes its renderer
 * again and deletes the objects it made in the lost context: two programs, six buffers and a texture for
 * each atlas page, of which there are as many as the context has texture units, at most 32. WebKit
 * reports each of these deletions as a console error, Chromium and Firefox as a warning, and nothing else
 * comes of them: the terminal goes on drawing with WebGL (FQ-F18). This counts, across reloads, the
 * contexts restored in a browser context's pages and the deletion reports they account for.
 */
export async function countWebglRestorations(
  context: BrowserContext,
): Promise<{ restored: number; reportsAccountedFor: number }> {
  const restorations = { restored: 0, reportsAccountedFor: 0 };
  await context.exposeBinding("agentBridgeWebglRestored", (_source, textureUnits: number) => {
    restorations.restored += 1;
    restorations.reportsAccountedFor += 8 + Math.min(32, textureUnits);
  });
  await context.addInitScript(() => {
    const watched = new WeakSet<HTMLCanvasElement>();
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const result = (
        getContext as (this: HTMLCanvasElement, ...args: unknown[]) => RenderingContext | null
      ).apply(this, args);
      const webgl2 =
        typeof WebGL2RenderingContext !== "undefined" && result instanceof WebGL2RenderingContext;
      if (webgl2 && !watched.has(this)) {
        watched.add(this);
        this.addEventListener("webglcontextrestored", () => {
          const page = window as unknown as { agentBridgeWebglRestored(units: number): Promise<void> };
          void page.agentBridgeWebglRestored(result.getParameter(result.MAX_TEXTURE_IMAGE_UNITS) as number);
        });
      }
      return result;
    } as typeof getContext;
  });
  return restorations;
}
