// Each tab tells the others whether it is in view, so the tab that shows
// desktop notifications knows whether any Agent Bridge tab is in front of the
// user, not only itself. What a tab last said counts for a limited time: a
// tab that closes without saying goodbye stops counting once it expires.
export const CHANNEL = "agent-bridge-presence";
export const HEARTBEAT_MS = 5_000;
export const EXPIRES_MS = 12_000;

export interface PresenceMessage {
  tab: string;
  inView: boolean;
  closing?: boolean;
  ask?: boolean;
}

interface Channel {
  postMessage(message: PresenceMessage): void;
  onmessage: ((event: MessageEvent<PresenceMessage>) => void) | null;
  close(): void;
}

export class Presence {
  private readonly others = new Map<string, { inView: boolean; heardAt: number }>();

  constructor(
    private readonly tab: string,
    private readonly channel: Channel | null,
    private readonly inViewHere: () => boolean,
    private readonly now: () => number = Date.now,
  ) {
    if (channel) channel.onmessage = (event) => this.receive(event.data);
  }

  announce(closing = false): void {
    this.channel?.postMessage({ tab: this.tab, inView: !closing && this.inViewHere(), closing });
  }

  askOthers(): void {
    this.channel?.postMessage({ tab: this.tab, inView: this.inViewHere(), ask: true });
  }

  receive(message: PresenceMessage): void {
    if (message.tab === this.tab) return;
    if (message.closing) {
      this.others.delete(message.tab);
      return;
    }
    this.others.set(message.tab, { inView: message.inView, heardAt: this.now() });
    if (message.ask) this.announce();
  }

  anyTabInView(): boolean {
    if (this.inViewHere()) return true;
    const now = this.now();
    let inView = false;
    for (const [tab, other] of this.others) {
      if (now - other.heardAt > EXPIRES_MS) this.others.delete(tab);
      else if (other.inView) inView = true;
    }
    return inView;
  }
}

function inViewHere(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

let presence: Presence | null = null;

export function startPresence(): void {
  if (presence) return;
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
  const tab = crypto.randomUUID();
  const started = new Presence(tab, channel, inViewHere);
  presence = started;
  const announce = () => started.announce();
  document.addEventListener("visibilitychange", announce);
  window.addEventListener("focus", announce);
  window.addEventListener("blur", announce);
  window.addEventListener("pagehide", () => started.announce(true));
  window.setInterval(announce, HEARTBEAT_MS);
  started.askOthers();
}

export function anyTabInView(): boolean {
  return presence ? presence.anyTabInView() : inViewHere();
}
