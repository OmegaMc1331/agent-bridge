import type { Page } from "@playwright/test";

import { api } from "./env";
import { screenText } from "./terminal";

interface RuntimeDiagnostics {
  pty: { bytes: number; last_read_ms_ago: number | null };
  terminal: { end_offset: number };
  transport: { clients: number; frames_sent: number; bytes_sent: number; resyncs: number };
}

interface BrowserTerminal {
  sessionId: string;
  renderer: string;
  phase: string | null;
  connection: {
    connects: number;
    bytes: number;
    snapshots: number;
    skips: number;
    resyncRequests: number;
    offset: number | null;
    backlog: number;
  } | null;
}

export interface Sample {
  at: number;
  pty: number;
  lastReadAgo: number | null;
  clients: number;
  framesSent: number;
  bytesSent: number;
  resyncs: number;
  browser: {
    renderer: string;
    phase: string | null;
    received: number;
    offset: number | null;
    backlog: number;
    snapshots: number;
    skips: number;
    connects: number;
  } | null;
}

export interface Progress {
  screen: string;
  samples: Sample[];
}

async function browserTerminal(page: Page, sessionId: string): Promise<BrowserTerminal | null> {
  try {
    const terminals = await page.evaluate(
      () => (window as { agentBridgeTerminals?: () => BrowserTerminal[] }).agentBridgeTerminals?.() ?? [],
    );
    return terminals.find((terminal) => terminal.sessionId === sessionId) ?? null;
  } catch {
    return null;
  }
}

export async function sample(token: string, page: Page, sessionId: string, since: number): Promise<Sample> {
  const [daemon, browser] = await Promise.all([
    api<RuntimeDiagnostics>(token, "GET", `/api/v1/sessions/${sessionId}/diagnostics`),
    browserTerminal(page, sessionId),
  ]);
  return {
    at: Date.now() - since,
    pty: daemon.pty.bytes,
    lastReadAgo: daemon.pty.last_read_ms_ago,
    clients: daemon.transport.clients,
    framesSent: daemon.transport.frames_sent,
    bytesSent: daemon.transport.bytes_sent,
    resyncs: daemon.transport.resyncs,
    browser: browser?.connection
      ? {
          renderer: browser.renderer,
          phase: browser.phase,
          received: browser.connection.bytes,
          offset: browser.connection.offset,
          backlog: browser.connection.backlog,
          snapshots: browser.connection.snapshots,
          skips: browser.connection.skips,
          connects: browser.connection.connects,
        }
      : null,
  };
}

export function caughtUp(sampled: Sample): boolean {
  return sampled.browser !== null && sampled.browser.offset === sampled.pty && sampled.browser.backlog === 0;
}

function summary(samples: Sample[]): string {
  return samples
    .slice(-8)
    .map((entry) => JSON.stringify(entry))
    .join("\n");
}

export async function followOutput(options: {
  token: string;
  page: Page;
  sessionId: string;
  since: number;
  samples: Sample[];
  done: (screen: string) => boolean;
  timeout: number;
  stalledAfter: number;
}): Promise<Progress> {
  const { token, page, sessionId, since, samples, done, timeout, stalledAfter } = options;
  const deadline = Date.now() + timeout;
  let lastChange = Date.now();
  while (Date.now() < deadline) {
    const previous = samples.at(-1);
    const current = await sample(token, page, sessionId, since);
    samples.push(current);
    const moved =
      !previous ||
      current.pty !== previous.pty ||
      current.bytesSent !== previous.bytesSent ||
      current.browser?.received !== previous.browser?.received;
    if (moved) lastChange = Date.now();
    const screen = await screenText(token, sessionId);
    if (done(screen)) return { screen, samples };
    if (Date.now() - lastChange > stalledAfter) {
      throw new Error(
        `no progress for ${String(stalledAfter)} ms: neither the agent, the daemon nor the page moved\n${summary(samples)}`,
      );
    }
  }
  throw new Error(
    `output did not finish within ${String(timeout)} ms while still moving\n${summary(samples)}`,
  );
}
