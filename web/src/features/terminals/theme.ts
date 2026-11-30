import type { ITheme } from "@xterm/xterm";

import type { ThemeName } from "../../api/types";

export interface TerminalTheme {
  name: ThemeName;
  label: string;
  light: boolean;
  terminal: ITheme;
}

const AGENT_BRIDGE_DARK: ITheme = {
  background: "#0a0c0f",
  foreground: "#d8dce1",
  cursor: "#e4e7eb",
  cursorAccent: "#0a0c0f",
  selectionBackground: "#2f4b3f",
  selectionInactiveBackground: "#25302b",
  black: "#1b1f25",
  red: "#f47174",
  green: "#6fd3a0",
  yellow: "#e9b949",
  blue: "#79b2f7",
  magenta: "#c79bf2",
  cyan: "#5fcfd6",
  white: "#c8cdd4",
  brightBlack: "#5d6671",
  brightRed: "#ff9294",
  brightGreen: "#8fe3b8",
  brightYellow: "#f4cf72",
  brightBlue: "#9dc7fb",
  brightMagenta: "#dab9f7",
  brightCyan: "#89e0e6",
  brightWhite: "#f3f5f7",
};

const AGENT_BRIDGE_LIGHT: ITheme = {
  background: "#f7f8fa",
  foreground: "#1f2328",
  cursor: "#1f2328",
  cursorAccent: "#f7f8fa",
  selectionBackground: "#c9e4d4",
  selectionInactiveBackground: "#dde9e2",
  black: "#24292f",
  red: "#c4314b",
  green: "#1a7f4b",
  yellow: "#8a6100",
  blue: "#0b62c4",
  magenta: "#8250df",
  cyan: "#0f7b84",
  white: "#6e7781",
  brightBlack: "#57606a",
  brightRed: "#d73a49",
  brightGreen: "#1f8f50",
  brightYellow: "#9a6700",
  brightBlue: "#0969da",
  brightMagenta: "#9a5cf0",
  brightCyan: "#1b7c83",
  brightWhite: "#8c959f",
};

const ONE_DARK: ITheme = {
  background: "#282c34",
  foreground: "#abb2bf",
  cursor: "#528bff",
  cursorAccent: "#282c34",
  selectionBackground: "#3e4451",
  selectionInactiveBackground: "#353b45",
  black: "#3f4451",
  red: "#e06c75",
  green: "#98c379",
  yellow: "#e5c07b",
  blue: "#61afef",
  magenta: "#c678dd",
  cyan: "#56b6c2",
  white: "#d7dae0",
  brightBlack: "#5c6370",
  brightRed: "#ef8189",
  brightGreen: "#a9d48a",
  brightYellow: "#f0d197",
  brightBlue: "#7cc0ff",
  brightMagenta: "#d58ff0",
  brightCyan: "#6fcbd6",
  brightWhite: "#f0f2f5",
};

const NORD: ITheme = {
  background: "#2e3440",
  foreground: "#d8dee9",
  cursor: "#d8dee9",
  cursorAccent: "#2e3440",
  selectionBackground: "#434c5e",
  selectionInactiveBackground: "#3b4252",
  black: "#3b4252",
  red: "#bf616a",
  green: "#a3be8c",
  yellow: "#ebcb8b",
  blue: "#81a1c1",
  magenta: "#b48ead",
  cyan: "#88c0d0",
  white: "#e5e9f0",
  brightBlack: "#616e88",
  brightRed: "#d08770",
  brightGreen: "#b4cf9d",
  brightYellow: "#f2d9a5",
  brightBlue: "#94b4d4",
  brightMagenta: "#c6a2bf",
  brightCyan: "#8fbcbb",
  brightWhite: "#eceff4",
};

const TOKYO_NIGHT: ITheme = {
  background: "#1a1b26",
  foreground: "#c0caf5",
  cursor: "#c0caf5",
  cursorAccent: "#1a1b26",
  selectionBackground: "#33467c",
  selectionInactiveBackground: "#283457",
  black: "#15161e",
  red: "#f7768e",
  green: "#9ece6a",
  yellow: "#e0af68",
  blue: "#7aa2f7",
  magenta: "#bb9af7",
  cyan: "#7dcfff",
  white: "#a9b1d6",
  brightBlack: "#565f89",
  brightRed: "#ff8fa3",
  brightGreen: "#b2df7f",
  brightYellow: "#f0c27f",
  brightBlue: "#94b6ff",
  brightMagenta: "#ccb0ff",
  brightCyan: "#a4dcff",
  brightWhite: "#c0caf5",
};

const MONOCHROME: ITheme = {
  background: "#101010",
  foreground: "#d4d4d4",
  cursor: "#f0f0f0",
  cursorAccent: "#101010",
  selectionBackground: "#3a3a3a",
  selectionInactiveBackground: "#2c2c2c",
  black: "#2a2a2a",
  red: "#c8c8c8",
  green: "#bdbdbd",
  yellow: "#d6d6d6",
  blue: "#a8a8a8",
  magenta: "#b4b4b4",
  cyan: "#c0c0c0",
  white: "#dcdcdc",
  brightBlack: "#7a7a7a",
  brightRed: "#e0e0e0",
  brightGreen: "#d8d8d8",
  brightYellow: "#ececec",
  brightBlue: "#cacaca",
  brightMagenta: "#d0d0d0",
  brightCyan: "#dadada",
  brightWhite: "#ffffff",
};

const DEFAULT_THEME: TerminalTheme = {
  name: "agent-bridge-dark",
  label: "Agent Bridge Dark",
  light: false,
  terminal: AGENT_BRIDGE_DARK,
};

export const THEMES: readonly TerminalTheme[] = [
  DEFAULT_THEME,
  { name: "agent-bridge-light", label: "Agent Bridge Light", light: true, terminal: AGENT_BRIDGE_LIGHT },
  { name: "one-dark", label: "One Dark", light: false, terminal: ONE_DARK },
  { name: "nord", label: "Nord", light: false, terminal: NORD },
  { name: "tokyo-night", label: "Tokyo Night", light: false, terminal: TOKYO_NIGHT },
  { name: "monochrome", label: "Monochrome", light: false, terminal: MONOCHROME },
];

export function themeFor(name: ThemeName): TerminalTheme {
  return THEMES.find((theme) => theme.name === name) ?? DEFAULT_THEME;
}

export const TERMINAL_FONT =
  '"JetBrains Mono", "Cascadia Mono", "Cascadia Code", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';
