import { describe, expect, it, vi } from "vitest";

import { holdResizes, onResizesReleased, resizesHeld } from "./resizeGate";

describe("resize gate", () => {
  it("holds resizes until every hold is released, then notifies once", () => {
    const released = vi.fn();
    const unsubscribe = onResizesReleased(released);
    const first = holdResizes();
    const second = holdResizes();
    expect(resizesHeld()).toBe(true);
    first();
    first();
    expect(resizesHeld()).toBe(true);
    expect(released).not.toHaveBeenCalled();
    second();
    expect(resizesHeld()).toBe(false);
    expect(released).toHaveBeenCalledTimes(1);
    unsubscribe();
    holdResizes()();
    expect(released).toHaveBeenCalledTimes(1);
  });
});
