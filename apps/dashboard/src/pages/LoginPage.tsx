import { useState, type ReactNode } from "react";
import { ShieldAlert } from "lucide-react";
import { COPY } from "../lib/copy.js";
import { useTheme } from "../lib/theme.js";
import { Button } from "../components/Button.js";

/**
 * Unauthenticated login page with GitHub OAuth sign-in and data-handling disclosure.
 */
export function LoginPage(): ReactNode {
  const [showDataHandling, setShowDataHandling] = useState(false);
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg)] px-4 py-8 text-[var(--text)]">
      <div className="absolute top-4 right-4">
        <Button
          variant="ghost"
          compact
          aria-label={COPY.global.themeToggleLabel}
          onClick={toggleTheme}
        >
          {theme === "dark" ? "Light theme" : "Dark theme"}
        </Button>
      </div>

      <main
        id="main-content"
        tabIndex={-1}
        className="w-full max-w-md rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-6 outline-none sm:p-8"
      >
        <div className="flex items-center gap-2 text-[var(--text)]">
          <ShieldAlert className="h-5 w-5 text-[var(--primary)]" aria-hidden="true" />
          <span className="text-[15px] font-semibold">{COPY.global.appName}</span>
        </div>

        <p className="mt-2 text-[14px] text-[var(--text-muted)]">{COPY.global.tagline}</p>

        <h1 className="mt-6 text-[24px] leading-8 font-semibold text-[var(--text)]">
          {COPY.login.heading}
        </h1>
        <p className="mt-2 text-[14px] leading-[22px] text-[var(--text-muted)]">
          {COPY.login.body}
        </p>

        <div className="mt-6">
          <a
            href="/auth/github/login"
            className="inline-flex h-10 w-full items-center justify-center rounded-[var(--radius-md)] bg-[var(--primary)] px-4 text-[14px] font-medium text-[var(--primary-fg)] no-underline transition-colors duration-150 hover:bg-[var(--primary-hover)]"
          >
            {COPY.global.signInButton}
          </a>
        </div>

        <div className="mt-4">
          <button
            type="button"
            aria-expanded={showDataHandling}
            onClick={() => {
              setShowDataHandling((prev) => !prev);
            }}
            className="text-[13px] font-medium text-[var(--link)] underline-offset-4 hover:underline cursor-pointer"
          >
            {COPY.login.dataHandlingLink}
          </button>

          {showDataHandling ? (
            <p className="mt-3 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[12px] leading-[18px] text-[var(--text-muted)]">
              {COPY.login.dataHandlingStatement}
            </p>
          ) : null}
        </div>
      </main>
    </div>
  );
}
