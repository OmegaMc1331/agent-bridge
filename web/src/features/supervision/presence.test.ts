import { describe, expect, it } from "vitest";

import { EXPIRES_MS, Presence, type PresenceMessage } from "./presence";

// Tabs connected by an in-memory channel that delivers at once.
function tabs(count: number) {
  let clock = 0;
  const entries: { presence: Presence; inView: boolean; deliver: (message: PresenceMessage) => void }[] = [];
  for (let index = 0; index < count; index++) {
    const channel = {
      onmessage: null as ((event: MessageEvent<PresenceMessage>) => void) | null,
      postMessage(message: PresenceMessage) {
        entries.forEach((entry, other) => {
          if (other !== index) entry.deliver(message);
        });
      },
      close() {},
    };
    const entry = {
      inView: false,
      deliver: (message: PresenceMessage) =>
        channel.onmessage?.({ data: message } as MessageEvent<PresenceMessage>),
      presence: undefined as unknown as Presence,
    };
    entry.presence = new Presence(
      `tab-${index}`,
      channel,
      () => entry.inView,
      () => clock,
    );
    entries.push(entry);
  }
  const at = (index: number) => {
    const entry = entries[index];
    if (!entry) throw new Error(`no tab ${index}`);
    return entry;
  };
  return {
    tab: (index: number) => at(index).presence,
    show(index: number, inView: boolean) {
      at(index).inView = inView;
      at(index).presence.announce();
    },
    advance(ms: number) {
      clock += ms;
    },
  };
}

describe("presence of Agent Bridge tabs", () => {
  it("lets a hidden tab know that another tab is in view", () => {
    const { tab, show } = tabs(2);
    const hidden = tab(0);
    const shown = tab(1);
    show(1, true);
    expect(hidden.anyTabInView()).toBe(true);
    expect(shown.anyTabInView()).toBe(true);
    show(1, false);
    expect(hidden.anyTabInView()).toBe(false);
  });

  it("forgets a tab that closed or stopped answering", () => {
    const set = tabs(3);
    set.show(1, true);
    set.show(2, true);
    set.tab(1).announce(true);
    expect(set.tab(0).anyTabInView()).toBe(true);
    set.advance(EXPIRES_MS + 1);
    expect(set.tab(0).anyTabInView()).toBe(false);
  });

  it("asks the tabs already open to say where they are", () => {
    const set = tabs(2);
    set.show(1, true);
    set.advance(EXPIRES_MS + 1);
    expect(set.tab(0).anyTabInView()).toBe(false);
    set.tab(0).askOthers();
    expect(set.tab(0).anyTabInView()).toBe(true);
  });

  it("counts a tab's own view without any message", () => {
    const lonely = new Presence("alone", null, () => true);
    expect(lonely.anyTabInView()).toBe(true);
  });
});
