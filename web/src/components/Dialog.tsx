import { X } from "lucide-react";
import { type FormEvent, type ReactNode, createContext, useContext, useEffect, useId, useRef } from "react";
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
}

const widths = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl" };

// A dialog opened from inside another one is rendered outside it: its form
// would otherwise be nested in the outer form, and browsers do not deliver
// the submit event of a nested form.
const InsideDialog = createContext(false);

export function Dialog({
  title,
  description,
  onClose,
  children,
  footer,
  onSubmit,
  width = "md",
  dismissible = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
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
    if (!dialog.open) dialog.showModal();
    const cancel = (event: Event) => {
      event.preventDefault();
      if (dismissibleRef.current) closeRef.current();
    };
    dialog.addEventListener("cancel", cancel);
    return () => {
      dialog.removeEventListener("cancel", cancel);
      if (dialog.open) dialog.close();
    };
  }, []);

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
      onMouseDown={(event) => {
        if (event.target === ref.current && dismissible) onClose();
      }}
    >
      <form onSubmit={submit} className="flex max-h-[85vh] flex-col">
        <header className="flex items-start gap-3 border-b border-line px-5 pb-3.5 pt-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-[15px] font-semibold leading-6">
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
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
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
