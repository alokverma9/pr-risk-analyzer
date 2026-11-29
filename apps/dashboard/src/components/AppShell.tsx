import { useQueryClient } from "@tanstack/react-query";
import { LogOut, Moon, ShieldAlert, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { api, type MeResponse } from "../lib/api.js";
import { COPY } from "../lib/copy.js";
import { useTheme } from "../lib/theme.js";
import { Button } from "./Button.js";

export interface AppShellProps {
  user?: MeResponse;
  children: ReactNode;
}

/**
 * Main application shell with skip link, top navigation bar, theme toggle,
 * user menu, main landmark, and footer.
 */
export function AppShell({ user, children }: AppShellProps): ReactNode {
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const handleSignOut = async (): Promise<void> => {
    try {
      await api.logout();
    } finally {
      queryClient.clear();
      void navigate("/login", { replace: true });
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)] text-[var(--text)]">
      <a href="#main-content" className="skip-link">
        {COPY.global.skipLink}
      </a>

      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              to="/"
              className="inline-flex items-center gap-2 font-semibold text-[var(--text)] no-underline hover:text-[var(--link)]"
            >
              <ShieldAlert className="h-5 w-5 text-[var(--primary)]" aria-hidden="true" />
              <span>{COPY.global.appName}</span>
            </Link>
            {user !== undefined ? (
              <nav aria-label="Primary">
                <Link
                  to="/"
                  className="text-[14px] font-medium text-[var(--text-muted)] no-underline hover:text-[var(--text)]"
                >
                  {COPY.repositories.heading}
                </Link>
              </nav>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              compact
              aria-label={COPY.global.themeToggleLabel}
              onClick={toggleTheme}
              title={COPY.global.themeToggleLabel}
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
              <span className="sr-only">{COPY.global.themeToggleLabel}</span>
            </Button>

            {user !== undefined ? (
              <div className="flex items-center gap-3 pl-2">
                <span className="hidden text-[13px] text-[var(--text-muted)] sm:inline">
                  {user.login}
                </span>
                <Button
                  variant="secondary"
                  compact
                  onClick={() => {
                    void handleSignOut();
                  }}
                >
                  <LogOut className="h-4 w-4 inline mr-1" aria-hidden="true" />
                  <span>{COPY.global.signOut}</span>
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8"
      >
        {children}
      </main>

      <footer className="border-t border-[var(--border)] py-4 text-center text-[12px] text-[var(--text-muted)]">
        <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">{COPY.global.footer}</div>
      </footer>
    </div>
  );
}
