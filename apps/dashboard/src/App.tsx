import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import { AppShell } from "./components/AppShell.js";
import { ErrorState, Skeleton } from "./components/States.js";
import { ApiError, api } from "./lib/api.js";
import { ThemeProvider } from "./lib/theme.js";
import { LoginPage } from "./pages/LoginPage.js";
import { NotFoundPage } from "./pages/NotFoundPage.js";
import { RepositoriesPage } from "./pages/RepositoriesPage.js";

const RepositoryDetailPage = lazy(async () => {
  const mod = await import("./pages/RepositoryDetailPage.js");
  return { default: mod.RepositoryDetailPage };
});

const RunsPage = lazy(async () => {
  const mod = await import("./pages/RunsPage.js");
  return { default: mod.RunsPage };
});

const RunDetailPage = lazy(async () => {
  const mod = await import("./pages/RunDetailPage.js");
  return { default: mod.RunDetailPage };
});

export function createDashboardQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) => {
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
            return false;
          }
          return failureCount < 2;
        },
      },
    },
  });
}

function RouteFocusManager(): null {
  const { pathname } = useLocation();
  useEffect(() => {
    const h1 = document.querySelector("h1");
    if (h1 instanceof HTMLElement) {
      if (!h1.hasAttribute("tabindex")) {
        h1.setAttribute("tabindex", "-1");
      }
      h1.focus({ preventScroll: true });
    }
  }, [pathname]);
  return null;
}

function AuthenticatedRoutes(): ReactNode {
  const location = useLocation();
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => api.getMe(),
  });

  if (meQuery.error instanceof ApiError && meQuery.error.status === 401) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  if (meQuery.isError) {
    return (
      <AppShell>
        <ErrorState
          error={meQuery.error}
          onRetry={() => {
            void meQuery.refetch();
          }}
        />
      </AppShell>
    );
  }

  if (meQuery.isPending) {
    return (
      <AppShell>
        <div aria-busy="true" aria-label="Loading session" className="space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-40 w-full" />
        </div>
      </AppShell>
    );
  }

  const pageFallback = (
    <div aria-busy="true" className="space-y-4">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-48 w-full" />
    </div>
  );

  return (
    <AppShell user={meQuery.data}>
      <Suspense fallback={pageFallback}>
        <Routes>
          <Route path="/" element={<RepositoriesPage />} />
          <Route path="/repos/:repoId" element={<RepositoryDetailPage />} />
          <Route path="/repos/:repoId/runs" element={<RunsPage />} />
          <Route path="/runs/:runId" element={<RunDetailPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}

/**
 * Root dashboard application with routing, theming, and session guard.
 */
export function DashboardRoutes(): ReactNode {
  return (
    <>
      <RouteFocusManager />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<AuthenticatedRoutes />} />
      </Routes>
    </>
  );
}

export function App({ queryClient }: { queryClient?: QueryClient }): ReactNode {
  const client = queryClient ?? createDashboardQueryClient();
  return (
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <DashboardRoutes />
        </BrowserRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
