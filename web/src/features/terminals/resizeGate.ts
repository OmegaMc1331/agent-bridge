const listeners = new Set<() => void>();
let held = 0;

export function holdResizes(): () => void {
  held += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held -= 1;
    if (held === 0) for (const listener of [...listeners]) listener();
  };
}

export function resizesHeld(): boolean {
  return held > 0;
}

export function onResizesReleased(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
