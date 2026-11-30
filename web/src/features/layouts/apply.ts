import type { Layout, SavedLayout } from "../../api/types";
import { useApp } from "../../stores/app";
import { groupsOf, missingSessions, openSessions, retainSessions } from "../../stores/layout";

export interface LayoutSummary {
  groups: number;
  tabs: number;
  missing: number;
}

export function summarize(layout: Layout, known: ReadonlySet<string>): LayoutSummary {
  return {
    groups: groupsOf(layout.root).length,
    tabs: openSessions(layout).length,
    missing: missingSessions(layout, known).length,
  };
}

export function describeSummary({ groups, tabs, missing }: LayoutSummary): string {
  const parts = [
    `${String(groups)} ${groups === 1 ? "group" : "groups"}`,
    `${String(tabs)} ${tabs === 1 ? "tab" : "tabs"}`,
  ];
  if (missing > 0) parts.push(`${String(missing)} no longer ${missing === 1 ? "exists" : "exist"}`);
  return parts.join(" · ");
}

export function openSavedLayout(saved: SavedLayout): void {
  const app = useApp.getState();
  const known = new Set(Object.keys(app.sessions));
  const missing = missingSessions(saved.layout, known).length;
  const layout = retainSessions(saved.layout, known);
  app.changeWorkspace((workspace) => ({ ...workspace, layout }));
  app.notify(
    missing === 0
      ? `Opened the layout “${saved.name}”.`
      : `Opened the layout “${saved.name}”. ${String(missing)} ${
          missing === 1 ? "session in it was deleted and is" : "sessions in it were deleted and are"
        } left out.`,
  );
}
