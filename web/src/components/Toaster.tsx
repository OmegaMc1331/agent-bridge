import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

import { useApp } from "../stores/app";

export function Toaster() {
  const toasts = useApp((state) => state.toasts);
  const dismiss = useApp((state) => state.dismissToast);
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.tone === "error" ? "alert" : "status"}
          className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-line-strong bg-raised px-3.5 py-3 text-sm shadow-xl shadow-black/40"
        >
          <span className="mt-0.5">
            {toast.tone === "error" ? (
              <CircleAlert size={16} className="text-danger" />
            ) : toast.tone === "success" ? (
              <CircleCheck size={16} className="text-accent" />
            ) : (
              <Info size={16} className="text-info" />
            )}
          </span>
          <p className="flex-1 break-words text-ink">{toast.message}</p>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => dismiss(toast.id)}
            className="-mr-1 rounded p-0.5 text-ink-faint hover:text-ink"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
