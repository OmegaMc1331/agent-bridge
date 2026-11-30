import type { Direction, GroupNode, Layout, LayoutNode, Workspace } from "../api/types";

export const MAX_GROUPS = 8;
export const MAX_TABS = 32;
export const MAX_RECENT = 12;
export const MIN_RATIO = 0.1;
export const MAX_RATIO = 0.9;

export type Preset = "single" | "split" | "quad";
export type Shape = Preset | "custom";
export type Side = "left" | "right" | "up" | "down";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class LayoutLimit extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LayoutLimit";
  }
}

export function groupsOf(node: LayoutNode): GroupNode[] {
  return node.type === "group" ? [node] : [...groupsOf(node.children[0]), ...groupsOf(node.children[1])];
}

export function firstGroup(node: LayoutNode): GroupNode {
  return node.type === "group" ? node : firstGroup(node.children[0]);
}

function lastGroup(node: LayoutNode): GroupNode {
  return node.type === "group" ? node : lastGroup(node.children[1]);
}

function idsOf(node: LayoutNode): string[] {
  return node.type === "group"
    ? [node.id]
    : [node.id, ...idsOf(node.children[0]), ...idsOf(node.children[1])];
}

export function findGroup(layout: Layout, id: string | null | undefined): GroupNode | undefined {
  return id ? groupsOf(layout.root).find((group) => group.id === id) : undefined;
}

export function groupOf(layout: Layout, sessionId: string): GroupNode | undefined {
  return groupsOf(layout.root).find((group) => group.tabs.includes(sessionId));
}

export function focusedGroup(layout: Layout): GroupNode {
  return findGroup(layout, layout.focused_group) ?? firstGroup(layout.root);
}

export function openSessions(layout: Layout): string[] {
  return groupsOf(layout.root).flatMap((group) => group.tabs);
}

export function visibleSessions(layout: Layout): string[] {
  const groups = layout.maximized_group
    ? groupsOf(layout.root).filter((group) => group.id === layout.maximized_group)
    : groupsOf(layout.root);
  return groups.flatMap((group) => (group.active ? [group.active] : []));
}

export function clampRatio(ratio: number): number {
  return Number.isFinite(ratio) ? Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio)) : 0.5;
}

function mapNode(node: LayoutNode, change: (node: LayoutNode) => LayoutNode): LayoutNode {
  if (node.type === "group") return change(node);
  const first = mapNode(node.children[0], change);
  const second = mapNode(node.children[1], change);
  const next =
    first === node.children[0] && second === node.children[1] ? node : { ...node, children: [first, second] };
  return change(next as LayoutNode);
}

function updateGroups(layout: Layout, change: (group: GroupNode) => GroupNode): Layout {
  const root = mapNode(layout.root, (node) => (node.type === "group" ? change(node) : node));
  return root === layout.root ? layout : { ...layout, root };
}

function updateGroup(layout: Layout, id: string, change: (group: GroupNode) => GroupNode): Layout {
  return updateGroups(layout, (group) => (group.id === id ? change(group) : group));
}

function freshId(taken: Iterable<string>, prefix: string): string {
  const used = new Set(taken);
  for (let index = 1; ; index += 1) {
    const id = `${prefix}-${index}`;
    if (!used.has(id)) return id;
  }
}

function emptyGroup(id: string): GroupNode {
  return { type: "group", id, tabs: [], active: null };
}

function withoutTab(group: GroupNode, sessionId: string): GroupNode {
  const index = group.tabs.indexOf(sessionId);
  if (index === -1) return group;
  const tabs = group.tabs.filter((tab) => tab !== sessionId);
  const active = group.active === sessionId ? (tabs[Math.min(index, tabs.length - 1)] ?? null) : group.active;
  return { ...group, tabs, active };
}

function withTab(group: GroupNode, sessionId: string, index?: number): GroupNode {
  const tabs = group.tabs.filter((tab) => tab !== sessionId);
  const at = index === undefined ? tabs.length : Math.max(0, Math.min(index, tabs.length));
  tabs.splice(at, 0, sessionId);
  return { ...group, tabs, active: sessionId };
}

function focus(layout: Layout, groupId: string): Layout {
  const maximized = layout.maximized_group === null ? null : groupId;
  if (layout.focused_group === groupId && layout.maximized_group === maximized) return layout;
  return { ...layout, focused_group: groupId, maximized_group: maximized };
}

export function focusGroup(layout: Layout, groupId: string): Layout {
  return findGroup(layout, groupId) ? focus(layout, groupId) : layout;
}

export function openTab(layout: Layout, sessionId: string, groupId?: string): Layout {
  const existing = groupOf(layout, sessionId);
  if (existing && (groupId === undefined || groupId === existing.id)) {
    const activated = updateGroup(layout, existing.id, (group) => ({ ...group, active: sessionId }));
    return focus(activated, existing.id);
  }
  if (existing && groupId !== undefined) return moveTab(layout, sessionId, groupId);
  const target = findGroup(layout, groupId) ?? focusedGroup(layout);
  if (target.tabs.length >= MAX_TABS) {
    throw new LayoutLimit(
      `A group holds at most ${MAX_TABS} tabs. Close a tab or open the session in another group.`,
    );
  }
  const index = target.active ? target.tabs.indexOf(target.active) + 1 : target.tabs.length;
  return focus(
    updateGroup(layout, target.id, (group) => withTab(group, sessionId, index)),
    target.id,
  );
}

export function closeTab(layout: Layout, sessionId: string): Layout {
  const group = groupOf(layout, sessionId);
  return group ? updateGroup(layout, group.id, (current) => withoutTab(current, sessionId)) : layout;
}

export function closeOtherTabs(layout: Layout, sessionId: string): Layout {
  const group = groupOf(layout, sessionId);
  if (!group) return layout;
  return updateGroup(layout, group.id, (current) => ({ ...current, tabs: [sessionId], active: sessionId }));
}

export function activateTab(layout: Layout, sessionId: string): Layout {
  return openTab(layout, sessionId, groupOf(layout, sessionId)?.id);
}

export function cycleTab(layout: Layout, delta: number): Layout {
  const group = focusedGroup(layout);
  if (group.tabs.length < 2) return layout;
  const index = group.active ? group.tabs.indexOf(group.active) : 0;
  const next = group.tabs[(index + delta + group.tabs.length) % group.tabs.length];
  if (next === undefined) return layout;
  return updateGroup(layout, group.id, (current) => ({ ...current, active: next }));
}

export function moveTab(layout: Layout, sessionId: string, groupId: string, index?: number): Layout {
  const target = findGroup(layout, groupId);
  if (!target) return layout;
  const source = groupOf(layout, sessionId);
  if (source?.id === target.id) {
    if (index === undefined) return focus(layout, target.id);
    const from = target.tabs.indexOf(sessionId);
    const at = index > from ? index - 1 : index;
    return focus(
      updateGroup(layout, target.id, (group) => withTab(group, sessionId, at)),
      target.id,
    );
  }
  if (target.tabs.length >= MAX_TABS) {
    throw new LayoutLimit(`A group holds at most ${MAX_TABS} tabs. Close a tab in that group first.`);
  }
  const moved = updateGroups(layout, (group) => {
    if (group.id === target.id) return withTab(group, sessionId, index);
    if (group.id === source?.id) return withoutTab(group, sessionId);
    return group;
  });
  return focus(moved, target.id);
}

function splitNode(
  layout: Layout,
  groupId: string,
  direction: Direction,
  fill: (group: GroupNode, fresh: GroupNode) => [GroupNode, GroupNode],
  before = false,
): { layout: Layout; created: string } {
  if (groupsOf(layout.root).length >= MAX_GROUPS) {
    throw new LayoutLimit(`The workspace holds at most ${MAX_GROUPS} groups. Close a group first.`);
  }
  const taken = idsOf(layout.root);
  const created = freshId(taken, "group");
  const splitId = freshId([...taken, created], "split");
  const root = mapNode(layout.root, (node) => {
    if (node.type !== "group" || node.id !== groupId) return node;
    const [kept, fresh] = fill(node, emptyGroup(created));
    return {
      type: "split",
      id: splitId,
      direction,
      ratio: 0.5,
      children: before ? [fresh, kept] : [kept, fresh],
    };
  });
  if (root === layout.root) return { layout, created: groupId };
  return { layout: { ...layout, root, focused_group: created, maximized_group: null }, created };
}

export function splitGroup(layout: Layout, groupId: string, direction: Direction): Layout {
  return splitNode(layout, groupId, direction, (group, fresh) => [group, fresh]).layout;
}

export function moveTabToNewGroup(
  layout: Layout,
  sessionId: string,
  side: Side,
  besideGroup?: string,
): Layout {
  const source = groupOf(layout, sessionId);
  const target = besideGroup ?? source?.id;
  if (!target || !findGroup(layout, target)) return layout;
  const direction: Direction = side === "left" || side === "right" ? "horizontal" : "vertical";
  const placed = splitNode(
    layout,
    target,
    direction,
    (group, fresh) => [withoutTab(group, sessionId), withTab(fresh, sessionId)],
    side === "left" || side === "up",
  ).layout;
  if (!source || source.id === target) return placed;
  return updateGroup(placed, source.id, (group) => withoutTab(group, sessionId));
}

export function closeGroup(layout: Layout, groupId: string): Layout {
  const groups = groupsOf(layout.root);
  if (!groups.some((group) => group.id === groupId)) return layout;
  if (layout.root.type === "group") {
    return {
      ...layout,
      root: { ...layout.root, tabs: [], active: null },
      maximized_group: null,
    };
  }
  let neighbour: string | null = null;
  const root = mapNode(layout.root, (node) => {
    if (node.type !== "split") return node;
    const [first, second] = node.children;
    if (first.type === "group" && first.id === groupId) {
      neighbour = firstGroup(second).id;
      return second;
    }
    if (second.type === "group" && second.id === groupId) {
      neighbour = lastGroup(first).id;
      return first;
    }
    return node;
  });
  const focused = layout.focused_group === groupId ? neighbour : layout.focused_group;
  return {
    root,
    focused_group: focused,
    maximized_group: layout.maximized_group === groupId ? null : layout.maximized_group,
  };
}

export function setRatio(layout: Layout, splitId: string, ratio: number): Layout {
  const value = clampRatio(ratio);
  const root = mapNode(layout.root, (node) =>
    node.type === "split" && node.id === splitId && node.ratio !== value ? { ...node, ratio: value } : node,
  );
  return root === layout.root ? layout : { ...layout, root };
}

export function toggleMaximize(layout: Layout, groupId: string): Layout {
  if (groupsOf(layout.root).length < 2 || !findGroup(layout, groupId)) return layout;
  return {
    ...layout,
    focused_group: groupId,
    maximized_group: layout.maximized_group === groupId ? null : groupId,
  };
}

export function resetSizes(layout: Layout): Layout {
  const root = mapNode(layout.root, (node) =>
    node.type === "split" && node.ratio !== 0.5 ? { ...node, ratio: 0.5 } : node,
  );
  return { ...layout, root, maximized_group: null };
}

export function shapeOf(layout: Layout): Shape {
  const { root } = layout;
  if (root.type === "group") return "single";
  const [first, second] = root.children;
  if (root.direction === "horizontal" && first.type === "group" && second.type === "group") return "split";
  const columns = (node: LayoutNode) =>
    node.type === "split" &&
    node.direction === "horizontal" &&
    node.children[0].type === "group" &&
    node.children[1].type === "group";
  if (root.direction === "vertical" && columns(first) && columns(second)) return "quad";
  return "custom";
}

export function applyPreset(layout: Layout, preset: Preset): Layout {
  if (shapeOf(layout) === preset)
    return layout.maximized_group ? { ...layout, maximized_group: null } : layout;
  const existing = groupsOf(layout.root);
  const slots = preset === "single" ? 1 : preset === "split" ? 2 : 4;
  const kept = existing.slice(0, slots - 1);
  const merged = existing.slice(slots - 1);
  const taken = existing.map((group) => group.id);
  const groups: GroupNode[] = [...kept];
  const [head] = merged;
  if (head) {
    const tabs = merged.flatMap((group) => group.tabs);
    if (tabs.length > MAX_TABS) {
      throw new LayoutLimit(
        `This layout would put ${tabs.length} tabs in one group; a group holds at most ${MAX_TABS}. Close some tabs first.`,
      );
    }
    const focusedMerged = merged.find((group) => group.id === layout.focused_group);
    const active = (focusedMerged ?? merged.find((group) => group.active))?.active ?? tabs[0] ?? null;
    groups.push({ ...head, tabs, active });
  }
  const slot = (index: number): GroupNode => {
    const existingGroup = groups[index];
    if (existingGroup) return existingGroup;
    const created = emptyGroup(freshId(taken, "group"));
    taken.push(created.id);
    groups[index] = created;
    return created;
  };
  const split = (direction: Direction, first: LayoutNode, second: LayoutNode): LayoutNode => {
    const id = freshId(taken, "split");
    taken.push(id);
    return { type: "split", id, direction, ratio: 0.5, children: [first, second] };
  };
  let root: LayoutNode;
  if (preset === "single") root = slot(0);
  else if (preset === "split") root = split("horizontal", slot(0), slot(1));
  else {
    const top = split("horizontal", slot(0), slot(1));
    root = split("vertical", top, split("horizontal", slot(2), slot(3)));
  }
  const ids = groups.map((group) => group.id);
  const focused = ids.includes(layout.focused_group ?? "")
    ? layout.focused_group
    : merged.some((group) => group.id === layout.focused_group)
      ? slot(slots - 1).id
      : firstGroup(root).id;
  return { root, focused_group: focused, maximized_group: null };
}

export function rectsOf(layout: Layout): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const walk = (node: LayoutNode, rect: Rect) => {
    if (node.type === "group") {
      rects.set(node.id, rect);
      return;
    }
    if (node.direction === "horizontal") {
      const width = rect.width * node.ratio;
      walk(node.children[0], { ...rect, width });
      walk(node.children[1], { ...rect, x: rect.x + width, width: rect.width - width });
    } else {
      const height = rect.height * node.ratio;
      walk(node.children[0], { ...rect, height });
      walk(node.children[1], { ...rect, y: rect.y + height, height: rect.height - height });
    }
  };
  walk(layout.root, { x: 0, y: 0, width: 1, height: 1 });
  return rects;
}

const EPSILON = 1e-6;

export function neighbour(layout: Layout, side: Side): string | null {
  const rects = rectsOf(layout);
  const current = rects.get(focusedGroup(layout).id);
  if (!current) return null;
  let best: { id: string; distance: number; offset: number } | null = null;
  for (const [id, rect] of rects) {
    if (id === focusedGroup(layout).id) continue;
    const horizontal = side === "left" || side === "right";
    const overlaps = horizontal
      ? rect.y < current.y + current.height - EPSILON && rect.y + rect.height > current.y + EPSILON
      : rect.x < current.x + current.width - EPSILON && rect.x + rect.width > current.x + EPSILON;
    if (!overlaps) continue;
    const distance =
      side === "left"
        ? current.x - (rect.x + rect.width)
        : side === "right"
          ? rect.x - (current.x + current.width)
          : side === "up"
            ? current.y - (rect.y + rect.height)
            : rect.y - (current.y + current.height);
    if (distance < -EPSILON) continue;
    const offset = horizontal ? Math.abs(rect.y - current.y) : Math.abs(rect.x - current.x);
    if (
      !best ||
      distance < best.distance - EPSILON ||
      (Math.abs(distance - best.distance) <= EPSILON && offset < best.offset)
    ) {
      best = { id, distance, offset };
    }
  }
  return best?.id ?? null;
}

export function cycleGroup(layout: Layout, delta: number): Layout {
  const groups = groupsOf(layout.root);
  if (groups.length < 2) return layout;
  const index = groups.findIndex((group) => group.id === focusedGroup(layout).id);
  const target = groups[(index + delta + groups.length) % groups.length];
  return target ? focus(layout, target.id) : layout;
}

export function retainSessions(layout: Layout, known: ReadonlySet<string>): Layout {
  const seen = new Set<string>();
  const cleaned = updateGroups(layout, (group) => {
    const tabs = group.tabs.filter((tab) => known.has(tab) && !seen.has(tab) && seen.add(tab));
    if (tabs.length === group.tabs.length && (group.active === null || tabs.includes(group.active)))
      return group;
    return {
      ...group,
      tabs,
      active: group.active && tabs.includes(group.active) ? group.active : (tabs[0] ?? null),
    };
  });
  const groups = groupsOf(cleaned.root).map((group) => group.id);
  const focused = groups.includes(cleaned.focused_group ?? "")
    ? cleaned.focused_group
    : firstGroup(cleaned.root).id;
  const maximized =
    groups.length > 1 && groups.includes(cleaned.maximized_group ?? "") ? cleaned.maximized_group : null;
  if (cleaned === layout && focused === layout.focused_group && maximized === layout.maximized_group)
    return layout;
  return { ...cleaned, focused_group: focused, maximized_group: maximized };
}

export function missingSessions(layout: Layout, known: ReadonlySet<string>): string[] {
  return openSessions(layout).filter((id) => !known.has(id));
}

export function recordRecent(recent: string[], sessionId: string): string[] {
  if (recent[0] === sessionId) return recent;
  return [sessionId, ...recent.filter((id) => id !== sessionId)].slice(0, MAX_RECENT);
}

export function withoutSession(workspace: Workspace, sessionId: string): Workspace {
  const layout = closeTab(workspace.layout, sessionId);
  const recent = workspace.recent_sessions.filter((id) => id !== sessionId);
  if (layout === workspace.layout && recent.length === workspace.recent_sessions.length) return workspace;
  return { ...workspace, layout, recent_sessions: recent };
}

export function toggleCollapsed(workspace: Workspace, projectId: string): Workspace {
  const collapsed = workspace.collapsed_projects.includes(projectId)
    ? workspace.collapsed_projects.filter((id) => id !== projectId)
    : [...workspace.collapsed_projects, projectId];
  return { ...workspace, collapsed_projects: collapsed };
}
