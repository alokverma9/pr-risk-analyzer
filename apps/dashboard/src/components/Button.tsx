import { Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  compact?: boolean;
  loading?: boolean;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--primary)] text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] border border-transparent",
  secondary:
    "bg-transparent text-[var(--text)] border border-[var(--border)] hover:bg-[var(--surface-raised)]",
  ghost:
    "bg-transparent text-[var(--text)] border border-transparent hover:bg-[var(--surface-raised)]",
};

/**
 * Accessible button following DESIGN_SYSTEM.md §4.
 */
export function Button({
  variant = "secondary",
  compact = false,
  loading = false,
  disabled = false,
  className = "",
  type = "button",
  children,
  ...rest
}: ButtonProps): ReactNode {
  const isDisabled = disabled || loading;
  const heightClass = compact
    ? "min-h-10 sm:min-h-8 h-8 px-3 text-[13px]"
    : "min-h-11 sm:min-h-9 h-9 px-4 text-[14px]";

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-disabled={isDisabled ? "true" : undefined}
      className={`inline-flex items-center justify-center gap-2 rounded-[var(--radius-md)] font-medium transition-colors duration-150 ${heightClass} ${VARIANT_CLASSES[variant]} ${isDisabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
      <span>{children}</span>
    </button>
  );
}
