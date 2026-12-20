import { useState } from "react";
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

  async function copyAddress() {
    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(address);
          setStatus("copied");
          window.setTimeout(() => setStatus("idle"), 1600);
          return;
        } catch {
          // Fall back to the selection-based copy for browsers that deny clipboard access.
        }
      }
      const input = document.createElement("textarea");
      input.value = address;
      input.setAttribute("readonly", "");
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand("copy");
      input.remove();
      if (!copied) throw new Error("Clipboard copy failed");
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    window.setTimeout(() => setStatus("idle"), 1600);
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
          {status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : label}
        </span>
      )}
    </button>
  );
}
