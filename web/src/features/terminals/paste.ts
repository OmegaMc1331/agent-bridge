import type { CtrlV } from "../../api/types";
import { IS_MAC, bindingFromEvent } from "../commands/keys";

const PASTE_END = "\x1b[201~";

/** Whether the browser should paste on this key instead of the terminal turning it into a control character
 * (0x16). On macOS Cmd+V pastes and Ctrl+V always belongs to the program. */
export function pastesOnKey(event: KeyboardEvent, ctrlV: CtrlV, mac = IS_MAC): boolean {
  return !mac && ctrlV !== "send" && bindingFromEvent(event) === "Ctrl+V";
}

/** Text that cannot end a bracketed paste early: what followed would reach the program as typed keys, Enter
 * included. The escape character is replaced by its printable symbol. */
export function insideBrackets(text: string): string {
  return text.replaceAll(PASTE_END, "\u241b[201~");
}

/** What to say when the clipboard gave no text, or null when the program may still have a use for it. */
export function noTextNotice(types: readonly string[], mac = IS_MAC): string | null {
  if (!types.includes("Files")) return "Nothing to paste: the clipboard has no text.";
  if (mac) return null;
  return "The clipboard holds an image or a file, not text. For an agent that reads images, set Ctrl+V to Send to terminal in Settings → Terminal.";
}
