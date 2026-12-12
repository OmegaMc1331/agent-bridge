import { X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { IconButton } from "./Button";

export interface DialogProps {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  onSubmit?: () => void;
  width?: "sm" | "md" | "lg";
  dismissible?: boolean;
  /** The dialog confirms something that cannot be undone: it opens on its safe choice. */
  destructive?: boolean;
}

const widths = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl" };

// A dialog opened from inside another one is rendered outside it: its form
// would otherwise be nested in the outer form, and browsers do not deliver
// the submit event of a nested form.
const InsideDialog = createContext(false);

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const FIELDS =
  'input:not(:disabled):not([type="hidden"]):not([type="file"]), select:not(:disabled), textarea:not(:disabled)';

function shown(element: HTMLElement): boolean {
  return !element.closest(".hidden, [hidden]");
}

function first(root: Element | null, selector: string): HTMLElement | undefined {
  return [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])].find(shown);
}

/**
 * Where a dialog opens: a field focused on mount or marked data-autofocus,
 * else the safe choice of a destructive confirmation, else the first field,
 * else the title, so a screen reader starts with what the dialog is about.
 */
function initialFocus(
  dialog: HTMLDialogElement,
  focused: Element | null,
  destructive: boolean,
): HTMLElement | null {
  if (focused instanceof HTMLElement && dialog.contains(focused) && focused !== dialog) return focused;
  const marked = first(dialog, "[data-autofocus]");
  if (marked) return marked;
  const footer = dialog.querySelector("footer");
  if (destructive) {
    const safe = first(footer, 'button:not([type="submit"]):not(:disabled)');
    if (safe) return safe;
  }
  return first(dialog.querySelector("[data-dialog-body]"), FIELDS) ?? dialog.querySelector<HTMLElement>("h2");
}

export function Dialog({
  title,
  description,
  onClose,
  children,
  footer,
  onSubmit,
  width = "md",
  dismissible = true,
  destructive = false,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [opener] = useState(() => document.activeElement);
  const destructiveRef = useRef(destructive);
  const titleId = useId();
  const closeRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  const nested = useContext(InsideDialog);

  useEffect(() => {
    closeRef.current = onClose;
    dismissibleRef.current = dismissible;
  });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const focused = document.activeElement;
    if (!dialog.open) dialog.showModal();
    initialFocus(dialog, focused, destructiveRef.current)?.focus();
    const cancel = (event: Event) => {
      event.preventDefault();
      if (dismissibleRef.current) closeRef.current();
    };
    dialog.addEventListener("cancel", cancel);
    return () => {
      dialog.removeEventListener("cancel", cancel);
      if (dialog.open) dialog.close();
      // Focus goes back where the dialog was opened from, unless something
      // else, such as the terminal a dialog created, has taken it since.
      const now = document.activeElement;
      const lost = !now || now === document.body || dialog.contains(now);
      if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);

  // A dialog whose content is replaced, as a form by its result, takes the focus back when the element that
  // had it went with the old content: otherwise it is left on the page behind, where Safari's Tab never
  // brings it back into the dialog.
  const firstTitle = useRef(title);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || title === firstTitle.current) return;
    firstTitle.current = title;
    const now = document.activeElement;
    if (!now || now === document.body) initialFocus(dialog, null, destructiveRef.current)?.focus();
  }, [title]);

  // Tab and Shift+Tab go round the dialog instead of leaving for the browser.
  const keepFocus = (event: KeyboardEvent<HTMLDialogElement>) => {
    // A dialog opened from this one is rendered outside it, but its keys
    // still reach this handler through React.
    if (event.key !== "Tab" || !event.currentTarget.contains(event.target as Node)) return;
    const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => shown(element) && element.closest("dialog") === event.currentTarget,
    );
    const firstElement = focusable.at(0);
    const lastElement = focusable.at(-1);
    if (!firstElement || !lastElement) return;
    const active = document.activeElement;
    const atTop = active === firstElement || active === event.currentTarget.querySelector("h2");
    if (event.shiftKey && atTop) {
      event.preventDefault();
      lastElement.focus();
    } else if (!event.shiftKey && active === lastElement) {
      event.preventDefault();
      firstElement.focus();
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onSubmit?.();
  };

  const content = (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`m-auto w-[calc(100%-2rem)] ${widths[width]} rounded-xl border border-line-strong bg-raised p-0 text-ink shadow-2xl shadow-black/60 backdrop:bg-black/60 backdrop:backdrop-blur-[2px]`}
      onKeyDown={keepFocus}
      onMouseDown={(event) => {
        if (event.target === ref.current && dismissible) onClose();
      }}
    >
      <form onSubmit={submit} className="flex max-h-[85vh] flex-col">
        <header className="flex items-start gap-3 border-b border-line px-5 pb-3.5 pt-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} tabIndex={-1} className="text-[15px] font-semibold leading-6 outline-none">
              {title}
            </h2>
            {description ? <div className="mt-0.5 text-sm text-ink-muted">{description}</div> : null}
          </div>
          {dismissible ? (
            <IconButton label="Close" onClick={onClose} className="-mr-1.5">
              <X size={16} />
            </IconButton>
          ) : null}
        </header>
        <div data-dialog-body className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {children}
        </div>
        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            {footer}
          </footer>
        ) : null}
      </form>
    </dialog>
  );
  return (
    <InsideDialog.Provider value>
      {nested ? createPortal(content, document.body) : content}
    </InsideDialog.Provider>
  );
}
