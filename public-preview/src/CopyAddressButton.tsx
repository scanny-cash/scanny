import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

type CopyAddressButtonProps = {
  address: string;
  label: string;
  buttonText?: string;
  compact?: boolean;
  className?: string;
  dataTestId?: string;
};

export default function CopyAddressButton({
  address,
  label,
  buttonText = "Copy",
  compact = false,
  className = "",
  dataTestId,
}: CopyAddressButtonProps) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const resetTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    },
    [],
  );

  function showTemporaryStatus(nextStatus: "copied" | "failed") {
    setStatus(nextStatus);
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
    }
    resetTimer.current = window.setTimeout(() => setStatus("idle"), 1600);
  }

  async function copyAddress() {
    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(address);
          showTemporaryStatus("copied");
          return;
        } catch {
          // Fall back to selection-based copying when clipboard access is denied.
        }
      }
      const textarea = document.createElement("textarea");
      textarea.value = address;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      let copied = false;
      try {
        textarea.select();
        copied = document.execCommand("copy");
      } finally {
        textarea.remove();
      }
      if (!copied) throw new Error("Clipboard copy failed");
      showTemporaryStatus("copied");
    } catch {
      showTemporaryStatus("failed");
    }
  }

  return (
    <button
      type="button"
      data-testid={dataTestId}
      onClick={() => void copyAddress()}
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-900/80 px-2 py-1.5 text-[10px] font-medium text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400 ${className}`}
    >
      {status === "copied" ? (
        <Check className="h-3.5 w-3.5 text-emerald-300" />
      ) : (
        <Copy className="h-3.5 w-3.5" />
      )}
      {!compact && (
        <span>
          {status === "copied"
            ? "Copied"
            : status === "failed"
              ? "Copy failed"
              : buttonText}
        </span>
      )}
      {compact && (
        <span className="sr-only">
          {status === "copied"
            ? "Copied"
            : status === "failed"
              ? "Copy failed"
              : label}
        </span>
      )}
    </button>
  );
}
