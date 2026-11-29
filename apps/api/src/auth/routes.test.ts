import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger, loadConfig } from "@pra/shared";
import { type AppFastifyInstance, buildApp } from "../app.js";
import { createGitHubOAuthClient, type GitHubOAuthClient } from "./github-oauth.js";
import {
  createInMemorySessionStore,
  OAUTH_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "./session-store.js";

const PEM_KIND = "RSA PRIVATE KEY";
const TEST_PEM = [
  `-----BEGIN ${PEM_KIND}-----`,
  "test-placeholder-api-key-body",
  `-----END ${PEM_KIND}-----`,
].join("\n");

function makeTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    PUBLIC_BASE_URL: "http://localhost:3000",
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pr_risk_analyzer",
    REDIS_URL: "redis://127.0.0.1:6379",
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: Buffer.from(TEST_PEM, "utf8").toString("base64"),
    GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
    GITHUB_CLIENT_ID: "Iv1.testclientid",
    GITHUB_CLIENT_SECRET: "test-client-secret",
    METRICS_TOKEN: "api-metrics-secret",
    ANTHROPIC_API_KEY: "test-anthropic-key-placeholder",
    SESSION_TTL_HOURS: "8",
  });
}

function extractCookieValue(
  setCookieHeaders: string | string[] | undefined,
  name: string,
): string | null {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders !== undefined
      ? [setCookieHeaders]
      : [];
  for (const header of list) {
    const firstPart = header.split(";")[0];
    if (firstPart !== undefined && firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  return null;
}

function findSetCookieHeader(
  setCookieHeaders: string | string[] | undefined,
  name: string,
): string | null {
  const list = Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : setCookieHeaders !== undefined
      ? [setCookieHeaders]
      : [];
  for (const header of list) {
    if (header.startsWith(`${name}=`)) {
      return header;
    }
  }
  return null;
}

describe("GitHub OAuth and session lifecycle", () => {
  const apps: AppFastifyInstance[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  it("completes PKCE login -> callback -> /api/v1/me -> logout flow and discards user token", async () => {
    let currentTimeMs = Date.parse("2026-11-28T10:00:00.000Z");
    const sessionStore = createInMemorySessionStore(() => currentTimeMs);
    const exchangeSpy = vi.fn<GitHubOAuthClient["exchangeCodeAndFetchUser"]>().mockResolvedValue({
      userId: "99",
      login: "octocat",
      avatarUrl: "https://avatars.githubusercontent.com/u/99",
      repoIds: [101n, 202n],
    });
    const realOAuth = createGitHubOAuthClient({
      clientId: "Iv1.testclientid",
      clientSecret: "test-client-secret",
      publicBaseUrl: "http://localhost:3000",
    });

    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
      sessionStore,
      oauthClient: {
        buildAuthorizeUrl: (params) => realOAuth.buildAuthorizeUrl(params),
        exchangeCodeAndFetchUser: exchangeSpy,
      },
    });
    apps.push(app);

    // 1. Login redirects to GitHub with state + PKCE S256 challenge and sets signed __Host-oauth cookie
    const loginRes = await app.inject({
      method: "GET",
      url: "/auth/github/login",
    });
    expect(loginRes.statusCode).toBe(302);
    const location = loginRes.headers.location;
    expect(location).toBeDefined();
    const authorizeUrl = new URL(String(location));
    expect(authorizeUrl.origin).toBe("https://github.com");
    expect(authorizeUrl.pathname).toBe("/login/oauth/authorize");
    expect(authorizeUrl.searchParams.get("client_id")).toBe("Iv1.testclientid");
    expect(authorizeUrl.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/auth/github/callback",
    );
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("code_challenge")).toBeTruthy();
    const state = authorizeUrl.searchParams.get("state");
    expect(state).toBeTruthy();

    const oauthCookieHeader = findSetCookieHeader(
      loginRes.headers["set-cookie"],
      OAUTH_COOKIE_NAME,
    );
    expect(oauthCookieHeader).toContain("HttpOnly");
    expect(oauthCookieHeader).toContain("Secure");
    expect(oauthCookieHeader).toContain("SameSite=Lax");
    expect(oauthCookieHeader).toContain("Path=/");
    const oauthCookieVal = extractCookieValue(loginRes.headers["set-cookie"], OAUTH_COOKIE_NAME);
    expect(oauthCookieVal).toBeTruthy();

    // 2. Callback validates state + PKCE, creates Redis session, sets __Host-session cookie
    const callbackRes = await app.inject({
      method: "GET",
      url: `/auth/github/callback?code=gh-code-123&state=${encodeURIComponent(String(state))}`,
      headers: {
        cookie: `${OAUTH_COOKIE_NAME}=${String(oauthCookieVal)}`,
      },
    });
    expect(callbackRes.statusCode).toBe(302);
    expect(callbackRes.headers.location).toBe("/");
    expect(exchangeSpy).toHaveBeenCalledTimes(1);
    const exchangeArgs = exchangeSpy.mock.calls[0]?.[0];
    expect(exchangeArgs?.code).toBe("gh-code-123");
    expect(typeof exchangeArgs?.codeVerifier).toBe("string");
    expect(exchangeArgs?.codeVerifier.length).toBeGreaterThan(20);

    const sessionCookieHeader = findSetCookieHeader(
      callbackRes.headers["set-cookie"],
      SESSION_COOKIE_NAME,
    );
    expect(sessionCookieHeader).toContain("HttpOnly");
    expect(sessionCookieHeader).toContain("Secure");
    expect(sessionCookieHeader).toContain("SameSite=Lax");
    expect(sessionCookieHeader).toContain("Path=/");
    const sessionId = extractCookieValue(callbackRes.headers["set-cookie"], SESSION_COOKIE_NAME);
    expect(sessionId).toBeTruthy();

    // 3. Authenticated /api/v1/me returns user profile + repoCount
    const meRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${String(sessionId)}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json()).toEqual({
      login: "octocat",
      avatarUrl: "https://avatars.githubusercontent.com/u/99",
      repoCount: 2,
    });

    // 4. Logout with wrong or missing Origin is rejected
    const badOriginLogout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${String(sessionId)}`,
        origin: "https://evil.example",
      },
    });
    expect(badOriginLogout.statusCode).toBe(401);

    const noOriginLogout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${String(sessionId)}`,
      },
    });
    expect(noOriginLogout.statusCode).toBe(401);

    // 5. Logout with matching Origin invalidates session
    const logoutRes = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${String(sessionId)}`,
        origin: "http://localhost:3000",
      },
    });
    expect(logoutRes.statusCode).toBe(204);

    const meAfterLogout = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${String(sessionId)}` },
    });
    expect(meAfterLogout.statusCode).toBe(401);

    // 6. Absolute TTL expiry works even without logout
    const newSessionId = await sessionStore.create(
      {
        userId: "99",
        login: "octocat",
        avatarUrl: "https://avatars.githubusercontent.com/u/99",
        repoIds: [101n],
      },
      60,
    );
    currentTimeMs += 61_000;
    const expiredRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${newSessionId}` },
    });
    expect(expiredRes.statusCode).toBe(401);
  });

  it("rejects OAuth callback on state mismatch, missing cookie, tampered cookie, or missing params", async () => {
    const sessionStore = createInMemorySessionStore();
    const realOAuth = createGitHubOAuthClient({
      clientId: "Iv1.testclientid",
      clientSecret: "test-client-secret",
      publicBaseUrl: "http://localhost:3000",
    });

    const app = buildApp({
      config: makeTestConfig(),
      logger: createLogger({ level: "silent" }),
      sessionStore,
      oauthClient: {
        buildAuthorizeUrl: (params) => realOAuth.buildAuthorizeUrl(params),
        exchangeCodeAndFetchUser: vi.fn(),
      },
    });
    apps.push(app);

    const loginRes = await app.inject({ method: "GET", url: "/auth/github/login" });
    const oauthCookieVal = extractCookieValue(loginRes.headers["set-cookie"], OAUTH_COOKIE_NAME);

    // Missing params
    const missingParams = await app.inject({
      method: "GET",
      url: "/auth/github/callback",
      headers: { cookie: `${OAUTH_COOKIE_NAME}=${String(oauthCookieVal)}` },
    });
    expect(missingParams.statusCode).toBe(401);

    // Missing cookie
    const missingCookie = await app.inject({
      method: "GET",
      url: "/auth/github/callback?code=abc&state=xyz",
    });
    expect(missingCookie.statusCode).toBe(401);

    // Tampered cookie
    const tamperedCookie = await app.inject({
      method: "GET",
      url: "/auth/github/callback?code=abc&state=xyz",
      headers: { cookie: `${OAUTH_COOKIE_NAME}=tampered.value` },
    });
    expect(tamperedCookie.statusCode).toBe(401);

    // State mismatch
    const stateMismatch = await app.inject({
      method: "GET",
      url: "/auth/github/callback?code=abc&state=wrong-state",
      headers: { cookie: `${OAUTH_COOKIE_NAME}=${String(oauthCookieVal)}` },
    });
    expect(stateMismatch.statusCode).toBe(401);
  });

  it("GitHubOAuthClient exchanges PKCE code, fetches paginated installations/repos, and omits token", async () => {
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://github.com/login/oauth/access_token") {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(rawBody) as Record<string, string>;
        expect(body["code_verifier"]).toBe("verifier-xyz");
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: "ghu_secret_in_memory_only" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url === "https://api.github.com/user") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 77,
              login: "alice",
              avatar_url: "https://avatars.githubusercontent.com/u/77",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.startsWith("https://api.github.com/user/installations?")) {
        return Promise.resolve(
          new Response(JSON.stringify({ total_count: 1, installations: [{ id: 500 }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.startsWith("https://api.github.com/user/installations/500/repositories?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ total_count: 2, repositories: [{ id: 1001 }, { id: 1002 }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    });

    const client = createGitHubOAuthClient({
      clientId: "Iv1.test",
      clientSecret: "secret",
      publicBaseUrl: "http://localhost:3000",
      fetchFn: fetchMock,
    });

    const result = await client.exchangeCodeAndFetchUser({
      code: "code-123",
      codeVerifier: "verifier-xyz",
    });

    expect(result).toEqual({
      userId: "77",
      login: "alice",
      avatarUrl: "https://avatars.githubusercontent.com/u/77",
      repoIds: [1001n, 1002n],
    });
    expect(Object.keys(result).sort()).toEqual(["avatarUrl", "login", "repoIds", "userId"]);
  });
});
