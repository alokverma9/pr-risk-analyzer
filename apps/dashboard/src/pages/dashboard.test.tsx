import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axeCore from "axe-core";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardRoutes } from "../App.js";

async function expectNoAxeViolations(container: HTMLElement): Promise<void> {
  const results = await axeCore.run(container);
  expect(results.violations).toEqual([]);
}
import { ChartFigure } from "../components/ChartFigure.js";
import { ErrorState } from "../components/States.js";
import { Table } from "../components/Table.js";
import { ApiError, api } from "../lib/api.js";
import { ThemeProvider } from "../lib/theme.js";
import { LoginPage } from "./LoginPage.js";
import { NotFoundPage } from "./NotFoundPage.js";
import { RepositoriesPage } from "./RepositoriesPage.js";
import { RepositoryDetailPage } from "./RepositoryDetailPage.js";
import { RunDetailPage } from "./RunDetailPage.js";
import { RunsPage } from "./RunsPage.js";

function renderWithProviders(
  ui: ReactNode,
  initialEntries: string[] = ["/"],
): ReturnType<typeof render> {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

function mockAuthenticatedApis() {
  vi.spyOn(api, "getMe").mockResolvedValue({
    login: "octocat",
    avatarUrl: "https://avatars.githubusercontent.com/u/1",
    repoCount: 1,
  });

  vi.spyOn(api, "getRepositories").mockResolvedValue({
    items: [
      {
        id: "101",
        fullName: "acme/api",
        isPrivate: true,
        runs30d: 12,
        avgScore30d: 62.5,
        costUsd30d: 0.4215,
        lastRunAt: "2026-11-28T10:00:00.000Z",
      },
    ],
  });

  vi.spyOn(api, "getRepositorySummary").mockResolvedValue({
    repository: { id: "101", fullName: "acme/api" },
    range: { from: "2026-10-29", to: "2026-11-28" },
    runs: { total: 12, succeeded: 10, failed: 1, skipped: 1, superseded: 0 },
    latencyMs: { queueWaitP50: 250, queueWaitP95: 900, durationP50: 4200, durationP95: 12500 },
    tokens: { input: 50000, output: 3000, costUsd: 0.4215 },
    risk: { avgScore: 62.5, distribution: { low: 4, medium: 4, high: 3, critical: 1 } },
  });

  vi.spyOn(api, "getTimeseries").mockImplementation((_repoId, metric) => {
    if (metric === "latency") {
      return Promise.resolve({
        metric: "latency",
        granularity: "day",
        points: [{ ts: "2026-11-28", p50Ms: 4200, p95Ms: 12500 }],
      });
    }
    if (metric === "usage") {
      return Promise.resolve({
        metric: "usage",
        granularity: "day",
        points: [{ ts: "2026-11-28", inputTokens: 50000, outputTokens: 3000, costUsd: 0.4215 }],
      });
    }
    return Promise.resolve({
      metric: "risk",
      granularity: "day",
      points: [{ ts: "2026-11-28", avgScore: 62.5, runs: 12 }],
    });
  });

  vi.spyOn(api, "getRepositoryRuns").mockResolvedValue({
    items: [
      {
        id: "run-1",
        prNumber: 42,
        prTitle: "Refactor billing pipeline",
        headSha: "abc1234567890",
        status: "succeeded",
        score: 71,
        level: "high",
        durationMs: 4200,
        queueWaitMs: 250,
        costUsd: 0.021,
        queuedAt: "2026-11-28T10:00:00.000Z",
      },
    ],
    nextCursor: null,
  });

  vi.spyOn(api, "getRunDetail").mockResolvedValue({
    id: "run-1",
    status: "succeeded",
    skipReason: null,
    attempt: 1,
    pullRequest: {
      number: 42,
      title: "Refactor billing pipeline",
      url: "https://github.com/acme/api/pull/42",
    },
    headSha: "abc1234567890abcdef",
    baseSha: "def4567890123abcdef",
    timings: {
      queueWaitMs: 250,
      durationMs: 4200,
      stages: { fetch_diff: 300, llm: 3100 },
    },
    assessment: {
      score: 71,
      level: "high",
      confidence: 0.85,
      summary: "Changes modify shared billing interfaces without new integration tests.",
      categories: {
        architectural: { score: 65, reasons: ["Touches core billing module"] },
        breaking_change: { score: 80, reasons: ["Changes exported invoice signature"] },
        test_coverage: { score: 70, reasons: ["No test changes detected"] },
        security_sensitive: { score: 15, reasons: [] },
      },
      reasons: [],
      recommendations: ["Add contract tests for invoice callers."],
      truncated: false,
      promptVersion: "v1",
      model: "claude-sonnet-4-5",
    },
    impact: {
      truncated: true,
      items: [
        {
          changedFile: "src/billing/index.ts",
          impactedFile: "src/api/invoices.ts",
          depth: 1,
          isTest: false,
        },
      ],
    },
    usage: [
      {
        attempt: 1,
        inputTokens: 12000,
        outputTokens: 600,
        costUsd: 0.021,
        latencyMs: 3100,
        status: "ok",
      },
    ],
  });
}

describe("Dashboard pages, states, keyboard navigation, and accessibility", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete document.documentElement.dataset["theme"];
  });

  it("redirects unauthenticated 401 responses to /login", async () => {
    vi.spyOn(api, "getMe").mockRejectedValue(new ApiError(401, "Unauthorized", "unauthenticated"));

    renderWithProviders(<DashboardRoutes />, ["/repos/101"]);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Sign in to see your repositories" }),
      ).toBeVisible();
    });
  });

  it("renders loading, empty, error, and partial states cleanly", async () => {
    // 1. Loading state
    vi.spyOn(api, "getRepositories").mockReturnValue(new Promise(() => {}));
    const { unmount } = renderWithProviders(<RepositoriesPage />);
    expect(screen.getByLabelText("Loading repositories")).toHaveAttribute("aria-busy", "true");
    unmount();

    // 2. Empty state
    vi.spyOn(api, "getRepositories").mockResolvedValue({ items: [] });
    const emptyView = renderWithProviders(<RepositoriesPage />);
    await waitFor(() => {
      expect(screen.getByText("No repositories yet")).toBeVisible();
    });
    emptyView.unmount();

    // 3. Error state with requestId and Try again button
    const onRetry = vi.fn();
    render(
      <ErrorState
        error={new ApiError(500, "Server error", "internal_error", "req-999")}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't load this page.");
    expect(screen.getByRole("alert")).toHaveTextContent("Reference: req-999");

    // 4. Partial state on RunDetailPage
    mockAuthenticatedApis();
    renderWithProviders(
      <Routes>
        <Route path="/runs/:runId" element={<RunDetailPage />} />
      </Routes>,
      ["/runs/run-1"],
    );
    await waitFor(() => {
      expect(screen.getByText("Showing 200 of many; analysis capped")).toBeVisible();
    });
  });

  it("supports keyboard navigation for sortable table headers and ChartFigure table toggle", async () => {
    const user = userEvent.setup();
    const onSort = vi.fn();

    render(
      <div>
        <Table
          ariaLabel="Repos"
          columns={[
            {
              key: "name",
              header: "Repository",
              sortable: true,
              render: (r: { name: string }) => r.name,
            },
          ]}
          rows={[{ name: "acme/api" }]}
          rowKey={(r) => r.name}
          sortKey="name"
          sortDir="asc"
          onSort={onSort}
        />
        <ChartFigure
          title="Latency over time"
          columns={[
            { key: "ts", header: "Date", render: (r: { ts: string; p50: number }) => r.ts },
            {
              key: "p50",
              header: "p50",
              render: (r: { ts: string; p50: number }) => String(r.p50),
            },
          ]}
          rows={[{ ts: "2026-11-28", p50: 420 }]}
          rowKey={(r) => r.ts}
          renderChart={() => <div>Chart canvas</div>}
        />
      </div>,
    );

    const sortButton = screen.getByRole("button", { name: "Repository" });
    sortButton.focus();
    await user.keyboard("{Enter}");
    expect(onSort).toHaveBeenCalledWith("name");

    const toggleButton = screen.getByRole("button", { name: "View as table" });
    toggleButton.focus();
    await user.keyboard(" ");
    expect(toggleButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "Latency over time" })).toBeVisible();
  });

  it.each(["dark", "light"] as const)(
    "has zero axe violations on every page in %s theme",
    async (theme) => {
      document.documentElement.dataset["theme"] = theme;
      mockAuthenticatedApis();

      // Login
      const login = renderWithProviders(<LoginPage />);
      await expectNoAxeViolations(login.container);
      login.unmount();

      // Repositories
      const repos = renderWithProviders(<RepositoriesPage />);
      await waitFor(() => {
        expect(screen.getByText("acme/api")).toBeVisible();
      });
      await expectNoAxeViolations(repos.container);
      repos.unmount();

      // Repository detail
      const repoDetail = renderWithProviders(
        <Routes>
          <Route path="/repos/:repoId" element={<RepositoryDetailPage />} />
        </Routes>,
        ["/repos/101"],
      );
      await waitFor(() => {
        expect(screen.getByRole("heading", { name: "acme/api" })).toBeVisible();
      });
      await expectNoAxeViolations(repoDetail.container);
      repoDetail.unmount();

      // Runs
      const runs = renderWithProviders(
        <Routes>
          <Route path="/repos/:repoId/runs" element={<RunsPage />} />
        </Routes>,
        ["/repos/101/runs"],
      );
      await waitFor(() => {
        expect(screen.getByText("#42 Refactor billing pipeline")).toBeVisible();
      });
      await expectNoAxeViolations(runs.container);
      runs.unmount();

      // Run detail
      const runDetail = renderWithProviders(
        <Routes>
          <Route path="/runs/:runId" element={<RunDetailPage />} />
        </Routes>,
        ["/runs/run-1"],
      );
      await waitFor(() => {
        expect(screen.getByText("#42 Refactor billing pipeline")).toBeVisible();
      });
      await expectNoAxeViolations(runDetail.container);
      runDetail.unmount();

      // NotFound
      const notFound = renderWithProviders(<NotFoundPage />);
      await expectNoAxeViolations(notFound.container);
      notFound.unmount();
    },
  );
});
