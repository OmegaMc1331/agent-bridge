import { Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";

import { useApp } from "../../stores/app";
import { describeSummary, openSavedLayout, summarize } from "../layouts/apply";
import { STATUS_LABELS } from "../sessions/status";
import { rank } from "./fuzzy";
import { formatBinding } from "./keys";
import { bindingsFor, commands } from "./registry";

export interface PaletteItem {
  id: string;
  group: string;
  title: string;
  detail: string;
  keywords: string;
  hint: string;
  disabled: string | null;
  run: () => void;
}

const MAX_RESULTS = 60;

export function paletteItems(): PaletteItem[] {
  const state = useApp.getState();
  const list = commands();
  const bindings = bindingsFor(state.preferences.shortcuts, list);
  const items: PaletteItem[] = list.map((command) => ({
    id: command.id,
    group: command.category,
    title: command.title,
    detail: "",
    keywords: command.keywords ?? "",
    hint: formatBinding(bindings.get(command.id) ?? ""),
    disabled: command.disabled?.() ?? null,
    run: command.run,
  }));
  const recent = state.workspace.recent_sessions;
  const rankOf = (id: string) => {
    const index = recent.indexOf(id);
    return index === -1 ? recent.length : index;
  };
  const projects = new Map(state.projects.map((project) => [project.id, project.name]));
  const sessions = Object.values(state.sessions).sort(
    (a, b) => rankOf(a.id) - rankOf(b.id) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const known = new Set(Object.keys(state.sessions));
  for (const saved of [...state.layouts].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  )) {
    items.push({
      id: `layout.open.${saved.id}`,
      group: "Open layout",
      title: saved.name,
      detail: describeSummary(summarize(saved.layout, known)),
      keywords: "saved layout",
      hint: "",
      disabled: null,
      run: () => openSavedLayout(saved),
    });
  }
  for (const session of sessions) {
    items.push({
      id: `open.${session.id}`,
      group: "Open session",
      title: session.name,
      detail: [
        projects.get(session.project_id),
        session.launch_configuration.profile_name,
        STATUS_LABELS[session.status],
      ]
        .filter(Boolean)
        .join(" · "),
      keywords: `${projects.get(session.project_id) ?? ""} ${session.launch_configuration.profile_name}`,
      hint: "",
      disabled: null,
      run: () => useApp.getState().openSession(session.id),
    });
  }
  return items;
}

export function searchPalette(items: PaletteItem[], query: string) {
  if (query.trim() === "")
    return items.map((item) => ({ item, positions: [] as number[] })).slice(0, MAX_RESULTS);
  const byTitle = rank(items, query, (item) => item.title);
  const matched = new Set(byTitle.map(({ item }) => item.id));
  const byKeywords = rank(
    items.filter((item) => !matched.has(item.id)),
    query,
    (item) => `${item.group} ${item.keywords} ${item.detail}`,
  );
  return [
    ...byTitle.map(({ item, match }) => ({ item, positions: match.positions })),
    ...byKeywords.map(({ item }) => ({ item, positions: [] as number[] })),
  ].slice(0, MAX_RESULTS);
}

function Highlighted({ text, positions }: { text: string; positions: number[] }) {
  if (positions.length === 0) return <>{text}</>;
  const marked = new Set(positions);
  const parts: { text: string; mark: boolean }[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const mark = marked.has(index);
    const last = parts.at(-1);
    if (last && last.mark === mark) last.text += text[index];
    else parts.push({ text: text[index] ?? "", mark });
  }
  return (
    <>
      {parts.map((part, index) =>
        part.mark ? (
          <mark key={index} className="bg-transparent font-semibold text-accent">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const closeRef = useRef(onClose);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [notice, setNotice] = useState("");
  const items = useMemo(() => paletteItems(), []);
  const results = useMemo(() => searchPalette(items, query), [items, query]);
  const listId = useId();
  const active = results[Math.min(activeIndex, results.length - 1)];

  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const cancel = (event: Event) => {
      event.preventDefault();
      closeRef.current();
    };
    dialog.addEventListener("cancel", cancel);
    return () => {
      dialog.removeEventListener("cancel", cancel);
      if (dialog.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${Math.min(activeIndex, results.length - 1)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, results.length]);

  const choose = (item: PaletteItem) => {
    if (item.disabled) {
      setNotice(item.disabled);
      return;
    }
    onClose();
    requestAnimationFrame(() => item.run());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex(
        (index) => (Math.min(index, results.length - 1) + delta + results.length) % results.length,
      );
      setNotice("");
    } else if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault();
      setActiveIndex((index) =>
        Math.max(0, Math.min(results.length - 1, index + (event.key === "PageDown" ? 8 : -8))),
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active) choose(active.item);
    }
  };

  return (
    <dialog
      ref={ref}
      aria-label="Commands"
      className="mx-auto mt-[12vh] w-[calc(100%-2rem)] max-w-xl rounded-xl border border-line-strong bg-raised p-0 text-ink shadow-2xl shadow-black/60 backdrop:bg-black/50"
      onMouseDown={(event) => {
        if (event.target === ref.current) onClose();
      }}
      data-testid="command-palette"
    >
      <div className="flex items-center gap-2 border-b border-line px-3">
        <Search size={15} className="shrink-0 text-ink-faint" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={active ? `${listId}-${active.item.id}` : undefined}
          aria-label="Type a command or a session name"
          placeholder="Type a command or a session name"
          value={query}
          maxLength={128}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
            setNotice("");
          }}
          onKeyDown={onKeyDown}
          className="h-11 min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-faint focus:outline-none"
        />
      </div>
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Commands"
        className="max-h-[50vh] overflow-y-auto p-1"
      >
        {results.length === 0 ? (
          <li className="px-3 py-6 text-center text-sm text-ink-faint" role="presentation">
            No command or session matches “{query.trim()}”.
          </li>
        ) : (
          results.map(({ item, positions }, index) => {
            const selected = active?.item.id === item.id;
            return (
              <li
                key={item.id}
                id={`${listId}-${item.id}`}
                role="option"
                aria-selected={selected}
                aria-disabled={item.disabled ? true : undefined}
                data-index={index}
                data-command={item.id}
                onMouseMove={() => setActiveIndex(index)}
                onClick={() => choose(item)}
                className={`flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-1.5 text-sm ${
                  selected ? "bg-hover" : ""
                } ${item.disabled ? "text-ink-faint" : "text-ink"}`}
                title={item.disabled ?? undefined}
              >
                <span className="w-24 shrink-0 truncate text-[11px] text-ink-faint">{item.group}</span>
                <span className="min-w-0 flex-1 truncate">
                  <Highlighted text={item.title} positions={positions} />
                  {item.detail ? <span className="ml-2 text-xs text-ink-faint">{item.detail}</span> : null}
                </span>
                {item.hint ? (
                  <kbd className="shrink-0 rounded border border-line-strong px-1.5 py-px font-sans text-[11px] text-ink-muted">
                    {item.hint}
                  </kbd>
                ) : null}
              </li>
            );
          })
        )}
      </ul>
      <p
        className="min-h-8 border-t border-line px-3 py-1.5 text-xs text-ink-faint"
        role="status"
        aria-live="polite"
      >
        {notice ||
          (active?.item.disabled ? `Unavailable: ${active.item.disabled}` : "Enter to run · Esc to close")}
      </p>
    </dialog>
  );
}
