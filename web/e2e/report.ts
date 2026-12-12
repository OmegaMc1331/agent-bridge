import type { ConsoleMessage } from "@playwright/test";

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
