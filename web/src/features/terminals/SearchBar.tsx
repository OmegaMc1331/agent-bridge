import { ArrowDown, ArrowUp, CaseSensitive, Regex, WholeWord, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { IconButton } from "../../components/Button";
import type { SearchResults, TerminalHandle } from "./registry";
import { MAX_PATTERN_LENGTH, SEARCH_HIGHLIGHT_LIMIT, patternProblem, useTerminalSearch } from "./search";

function initialQuery(handle: TerminalHandle): string {
  const selection = handle.selection();
  return selection.includes("\n") || selection.length > MAX_PATTERN_LENGTH ? "" : selection;
}

function summary(query: string, problem: string | null, results: SearchResults | null): string {
  if (problem || query === "" || !results) return "";
  if (results.count === 0) return "No results";
  const total =
    results.count >= SEARCH_HIGHLIGHT_LIMIT ? `${String(SEARCH_HIGHLIGHT_LIMIT)}+` : String(results.count);
  return results.index < 0 ? `${total} results` : `${String(results.index + 1)} of ${total}`;
}

export function SearchBar({
  handle,
  request,
  onClose,
}: {
  handle: TerminalHandle;
  request: number;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const flags = useTerminalSearch((state) => state.flags);
  const setFlags = useTerminalSearch((state) => state.setFlags);
  const [query, setQuery] = useState(() => initialQuery(handle));
  const [results, setResults] = useState<SearchResults | null>(null);
  const problem = patternProblem(query, flags.regex);

  useEffect(() => handle.onSearchResults(setResults), [handle]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [request]);

  useEffect(() => {
    if (problem || query === "") handle.clearSearch();
    else handle.search(query, flags, "next", true);
  }, [handle, query, flags, problem]);

  useEffect(() => () => handle.clearSearch(), [handle]);

  const step = (direction: "next" | "previous") => {
    if (!problem && query !== "") handle.search(query, flags, direction);
  };

  const close = () => {
    onClose();
    handle.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      step(event.shiftKey ? "previous" : "next");
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.altKey && !event.ctrlKey && !event.metaKey) {
      const toggle = { KeyC: "caseSensitive", KeyW: "wholeWord", KeyR: "regex" } as const;
      const flag = toggle[event.code as keyof typeof toggle] as keyof typeof flags | undefined;
      if (flag) {
        event.preventDefault();
        setFlags({ [flag]: !flags[flag] });
      }
    }
  };

  const text = summary(query, problem, results);
  return (
    <div
      role="search"
      aria-label="Find in terminal"
      className="absolute right-3 top-2 z-20 flex w-[min(26rem,calc(100%-1.5rem))] flex-col rounded-lg border border-line-strong bg-raised shadow-lg shadow-black/40"
      onMouseDown={(event) => event.stopPropagation()}
      data-testid="terminal-search"
    >
      <div className="flex items-center gap-0.5 p-1">
        <input
          ref={inputRef}
          type="text"
          value={query}
          maxLength={MAX_PATTERN_LENGTH + 1}
          spellCheck={false}
          autoComplete="off"
          aria-label="Find in terminal"
          aria-invalid={problem ? true : undefined}
          placeholder="Find in terminal"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          className={`h-7 min-w-0 flex-1 rounded-md border bg-canvas px-2 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none ${
            problem ? "border-danger/70" : "border-line-strong focus:border-accent/60"
          }`}
        />
        <IconButton
          label="Match case (Alt+C)"
          aria-pressed={flags.caseSensitive}
          active={flags.caseSensitive}
          onClick={() => setFlags({ caseSensitive: !flags.caseSensitive })}
        >
          <CaseSensitive size={15} />
        </IconButton>
        <IconButton
          label="Match whole word (Alt+W)"
          aria-pressed={flags.wholeWord}
          active={flags.wholeWord}
          onClick={() => setFlags({ wholeWord: !flags.wholeWord })}
        >
          <WholeWord size={15} />
        </IconButton>
        <IconButton
          label="Use regular expression (Alt+R)"
          aria-pressed={flags.regex}
          active={flags.regex}
          onClick={() => setFlags({ regex: !flags.regex })}
        >
          <Regex size={15} />
        </IconButton>
        <span
          className="w-[4.75rem] shrink-0 truncate px-1 text-center text-[11px] tabular-nums text-ink-faint"
          aria-live="polite"
          data-testid="search-count"
        >
          {text}
        </span>
        <IconButton
          label="Previous match (Shift+Enter)"
          disabled={!!problem || query === ""}
          onClick={() => step("previous")}
        >
          <ArrowUp size={14} />
        </IconButton>
        <IconButton
          label="Next match (Enter)"
          disabled={!!problem || query === ""}
          onClick={() => step("next")}
        >
          <ArrowDown size={14} />
        </IconButton>
        <IconButton label="Close (Escape)" onClick={close}>
          <X size={14} />
        </IconButton>
      </div>
      {problem ? (
        <p className="border-t border-line px-2.5 py-1.5 text-[11px] text-danger" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
