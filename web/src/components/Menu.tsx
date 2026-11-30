import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}

export type MenuEntry = MenuItem | "separator";

export interface MenuProps {
  label: string;
  trigger: ReactNode;
  items: MenuEntry[];
  align?: "start" | "end";
  triggerClassName?: string;
}

type Anchor =
  | { kind: "element"; ref: RefObject<HTMLElement | null>; align: "start" | "end" }
  | { kind: "point"; x: number; y: number };

interface MenuListProps {
  id?: string;
  label: string;
  items: MenuEntry[];
  anchor: Anchor;
  onClose: (restoreFocus: boolean) => void;
}

function MenuList({ id, label, items, anchor, onClose }: MenuListProps) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  });

  useLayoutEffect(() => {
    const list = listRef.current?.getBoundingClientRect();
    if (!list) return;
    let left: number;
    let below: number;
    let above: number;
    if (anchor.kind === "point") {
      left = anchor.x;
      below = anchor.y;
      above = anchor.y - list.height;
    } else {
      const element = anchor.ref.current?.getBoundingClientRect();
      if (!element) return;
      left = anchor.align === "end" ? element.right - list.width : element.left;
      below = element.bottom + 4;
      above = element.top - list.height - 4;
    }
    const top = below + list.height > window.innerHeight - 8 ? above : below;
    setPosition({
      top: Math.max(8, top),
      left: Math.min(Math.max(8, left), window.innerWidth - list.width - 8),
    });
  }, [anchor]);

  useEffect(() => {
    const first = listRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    first?.focus();
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (listRef.current?.contains(target)) return;
      if (anchor.kind === "element" && anchor.ref.current?.contains(target)) return;
      closeRef.current(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        closeRef.current(true);
      }
      if (event.key === "Tab") closeRef.current(false);
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        event.preventDefault();
        const buttons = [
          ...(listRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
        ];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : event.key === "ArrowDown"
                ? index + 1
                : index - 1;
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }
    };
    const onResize = () => closeRef.current(false);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor]);

  return (
    <div
      ref={listRef}
      id={id}
      role="menu"
      aria-label={label}
      style={position ? { top: position.top, left: position.left } : { top: -9999, left: -9999 }}
      className="fixed z-50 min-w-48 max-w-80 rounded-lg border border-line-strong bg-raised p-1 shadow-xl shadow-black/50"
      onContextMenu={(event) => event.preventDefault()}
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
              onClose(true);
              item.onSelect();
            }}
            className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus:bg-hover disabled:cursor-not-allowed disabled:opacity-40 ${
              item.danger ? "text-danger hover:bg-danger/10 focus:bg-danger/10" : "text-ink hover:bg-hover"
            }`}
          >
            <span className="flex size-4 shrink-0 items-center justify-center text-current opacity-80">
              {item.icon}
            </span>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.hint ? <span className="shrink-0 pl-2 text-xs text-ink-faint">{item.hint}</span> : null}
          </button>
        ),
      )}
    </div>
  );
}

export function Menu({ label, trigger, items, align = "end", triggerClassName = "" }: MenuProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const [anchor] = useState<Anchor>(() => ({ kind: "element", ref: buttonRef, align }));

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
          setOpen((value) => !value);
        }}
        className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent ${
          open ? "bg-hover text-ink" : ""
        } ${triggerClassName}`}
      >
        {trigger}
      </button>
      {open ? (
        <MenuList
          id={menuId}
          label={label}
          items={items}
          anchor={anchor}
          onClose={(restoreFocus) => {
            setOpen(false);
            if (restoreFocus) buttonRef.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

export interface ContextMenuState {
  x: number;
  y: number;
  returnFocus: HTMLElement | null;
}

export function ContextMenu({
  label,
  items,
  at,
  onClose,
}: {
  label: string;
  items: MenuEntry[];
  at: ContextMenuState;
  onClose: () => void;
}) {
  const [anchor] = useState<Anchor>(() => ({ kind: "point", x: at.x, y: at.y }));
  return (
    <MenuList
      label={label}
      items={items}
      anchor={anchor}
      onClose={(restoreFocus) => {
        onClose();
        if (restoreFocus) at.returnFocus?.focus();
      }}
    />
  );
}
