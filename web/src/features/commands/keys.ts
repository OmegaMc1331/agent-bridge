export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const MODIFIERS = ["Ctrl", "Alt", "Shift", "Meta"] as const;
type Modifier = (typeof MODIFIERS)[number];

const CODE_NAMES: Record<string, string> = {
  Backquote: "Backquote",
  Minus: "Minus",
  Equal: "Equal",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
};

const KEY_LABELS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  PageUp: "Page Up",
  PageDown: "Page Down",
};

export function keyName(event: Pick<KeyboardEvent, "key" | "code">): string | null {
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase();
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  if (/^(Digit|Numpad)[0-9]$/.test(event.code)) return event.code.slice(-1);
  if (/^F([1-9]|1[0-2])$/.test(event.code)) return event.code;
  return CODE_NAMES[event.code] ?? null;
}

function resolveMod(part: string, mac: boolean): string {
  return part === "Mod" ? (mac ? "Meta" : "Ctrl") : part;
}

export function canonical(binding: string, mac = IS_MAC): string {
  if (binding === "") return "";
  const parts = binding.split("+").map((part) => resolveMod(part, mac));
  const key = parts.filter((part) => !MODIFIERS.includes(part as Modifier));
  const modifiers = MODIFIERS.filter((modifier) => parts.includes(modifier));
  return [...modifiers, ...key].join("+");
}

export function isAltGrText(event: KeyboardEvent): boolean {
  if (event.getModifierState?.("AltGraph")) return true;
  return event.ctrlKey && event.altKey && event.key.length === 1 && !/^[a-z0-9]$/i.test(event.key);
}

export function bindingFromEvent(event: KeyboardEvent): string | null {
  if (["Control", "Alt", "Shift", "Meta", "AltGraph", "OS"].includes(event.key)) return null;
  const key = keyName(event);
  if (!key) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

export function formatBinding(binding: string, mac = IS_MAC): string {
  if (binding === "") return "";
  return canonical(binding, mac)
    .split("+")
    .map((part) => {
      if (part === "Meta") return mac ? "Cmd" : "Meta";
      if (part === "Alt" && mac) return "Option";
      return KEY_LABELS[part] ?? part;
    })
    .join("+");
}

// Written as people write them; compared in canonical modifier order.
const combinations = (list: string[]) => new Set(list.map((binding) => canonical(binding, false)));

const TERMINAL_COPY_PASTE = combinations(["Ctrl+Shift+C", "Ctrl+Shift+V", "Meta+C", "Meta+V"]);

const BROWSER_RESERVED = combinations([
  "Ctrl+T",
  "Ctrl+W",
  "Ctrl+N",
  "Ctrl+Tab",
  "Ctrl+Shift+Tab",
  "Ctrl+PageUp",
  "Ctrl+PageDown",
  "Ctrl+Shift+N",
  "Ctrl+Shift+T",
  "Ctrl+Shift+W",
  "Ctrl+Shift+Q",
  "Ctrl+Shift+Delete",
  "Ctrl+Shift+I",
  "Ctrl+Shift+J",
  "Meta+T",
  "Meta+W",
  "Meta+N",
  "Meta+Q",
  "Meta+H",
  "Meta+M",
  "Meta+Shift+N",
  "Meta+Shift+T",
  "Meta+Alt+I",
  "Meta+Alt+J",
  "Meta+Alt+C",
  "Meta+Alt+U",
  "Meta+Alt+B",
  "Meta+Alt+L",
  "Alt+F4",
]);

const FIREFOX_RESERVED = combinations(["Ctrl+Shift+P", "Meta+Shift+P"]);

export type BindingProblem =
  { kind: "terminal"; message: string } | { kind: "browser"; message: string } | null;

export function bindingProblem(binding: string, mac = IS_MAC): BindingProblem {
  const value = canonical(binding, mac);
  if (value === "") return null;
  const parts = value.split("+");
  const key = parts.at(-1) ?? "";
  const modifiers = new Set(parts.slice(0, -1));
  const functionKey = /^F([1-9]|1[0-2])$/.test(key);
  const ctrl = modifiers.has("Ctrl");
  const alt = modifiers.has("Alt");
  const shift = modifiers.has("Shift");
  const meta = modifiers.has("Meta");
  if (TERMINAL_COPY_PASTE.has(value)) {
    return { kind: "terminal", message: "This combination copies or pastes in the terminal." };
  }
  if (!meta && !functionKey) {
    const count = Number(ctrl) + Number(alt) + Number(shift);
    if (count <= 1) {
      return {
        kind: "terminal",
        message: "Terminal programs need this key. Add another modifier, such as Ctrl+Alt or Ctrl+Shift.",
      };
    }
    if (alt && shift && !ctrl) {
      return { kind: "terminal", message: "Terminal programs use Alt combinations. Add Ctrl." };
    }
  }
  if (BROWSER_RESERVED.has(value)) {
    return { kind: "browser", message: "Your browser keeps this combination for itself." };
  }
  if (FIREFOX_RESERVED.has(value)) {
    return { kind: "browser", message: "Firefox uses this combination for a private window." };
  }
  return null;
}
