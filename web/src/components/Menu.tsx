import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}

export interface MenuProps {
  label: string;
  trigger: ReactNode;
  items: (MenuItem | "separator")[];
  align?: "start" | "end";
  triggerClassName?: string;
}

export function Menu({ label, trigger, items, align = "end", triggerClassName = "" }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    if (!open || !buttonRef.current || !listRef.current) return;
    const button = buttonRef.current.getBoundingClientRect();
    const list = listRef.current.getBoundingClientRect();
    const left = align === "end" ? button.right - list.width : button.left;
    const below = button.bottom + 4;
    const top = below + list.height > window.innerHeight - 8 ? button.top - list.height - 4 : below;
    setPosition({
      top: Math.max(8, top),
      left: Math.min(Math.max(8, left), window.innerWidth - list.width - 8),
    });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const first = listRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    first?.focus();
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!listRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const buttons = [
          ...(listRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
        ];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "ArrowDown" ? index + 1 : index - 1;
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setPosition(null);
          setOpen((value) => !value);
        }}
        className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent ${
          open ? "bg-hover text-ink" : ""
        } ${triggerClassName}`}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={listRef}
          id={menuId}
          role="menu"
          aria-label={label}
          style={position ? { top: position.top, left: position.left } : { top: -9999, left: -9999 }}
          className="fixed z-50 min-w-48 rounded-lg border border-line-strong bg-raised p-1 shadow-xl shadow-black/50"
        >
          {items.map((item, index) =>
            item === "separator" ? (
              <div key={`separator-${index}`} role="separator" className="my-1 h-px bg-line" />
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  item.onSelect();
                }}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus:bg-hover disabled:cursor-not-allowed disabled:opacity-40 ${
                  item.danger
                    ? "text-danger hover:bg-danger/10 focus:bg-danger/10"
                    : "text-ink hover:bg-hover"
                }`}
              >
                <span className="flex size-4 items-center justify-center text-current opacity-80">
                  {item.icon}
                </span>
                <span className="flex-1">{item.label}</span>
                {item.hint ? <span className="text-xs text-ink-faint">{item.hint}</span> : null}
              </button>
            ),
          )}
        </div>
      ) : null}
    </>
  );
}
