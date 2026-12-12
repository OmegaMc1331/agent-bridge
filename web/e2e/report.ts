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
