import { useEffect } from "react";

import { bindingFromEvent, canonical, isAltGrText } from "../features/commands/keys";
import { bindingsFor, commands } from "../features/commands/registry";
import { useApp } from "../stores/app";
import { useDialogs } from "../stores/dialogs";

let recording = false;

export function setRecordingShortcut(value: boolean): void {
  recording = value;
}

export function useShortcuts(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (recording || event.defaultPrevented || event.isComposing || isAltGrText(event)) return;
      const binding = bindingFromEvent(event);
      if (!binding) return;
      const pressed = canonical(binding);
      const list = commands();
      const bindings = bindingsFor(useApp.getState().preferences.shortcuts, list);
      const command = list.find((candidate) => bindings.get(candidate.id) === pressed);
      if (!command) return;
      const dialogs = useDialogs.getState().stack;
      const paletteOnly = dialogs.length > 0 && dialogs.every((dialog) => dialog.kind === "palette");
      if (dialogs.length > 0 && !(command.id === "palette.open" && paletteOnly)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const reason = command.disabled?.() ?? null;
      if (reason) {
        useApp.getState().notify(reason);
        return;
      }
      command.run();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}
