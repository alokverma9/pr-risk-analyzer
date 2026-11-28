import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NotFoundError,
  RateLimitedError,
  UnauthorizedError,
  UpstreamError,
  ValidationError,
  type Logger,
} from "@pra/shared";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createGithubApp } from "./app.js";
import { DiffTooLargeError } from "./errors.js";
import type { GithubRateLimitMetric, GithubRequestMetric } from "./metrics.js";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = resolve(TEST_DIR, "../../../fixtures/github");
const BASE_URL = "https://api.github.test";
const INSTALLATION_ID = 12345;

function loadFixture(name: string): string {
  return readFileSync(resolve(FIXTURES_DIR, name), "utf8");
}

function loadJsonFixture(name: string): JsonBodyType {
  return JSON.parse(loadFixture(name)) as JsonBodyType;
}

const { privateKey: TEST_PRIVATE_KEY } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

function mockInstallationToken(token = "ghs_test_installation_token_1") {
  return http.post(`${BASE_URL}/app/installations/${String(INSTALLATION_ID)}/access_tokens`, () => {
    return HttpResponse.json(
      {
        token,
        expires_at: "2099-01-01T00:00:00Z",
        permissions: { pull_requests: "write", contents: "read", metadata: "read" },
      },
      { status: 201 },
    );
  });
}

function createSpyLogger() {
  const entries: Array<{ level: string; message: string; bindings: unknown }> = [];
  const logger = {
    debug(obj: unknown, msg?: string) {
      entries.push({ level: "debug", message: msg ?? "", bindings: obj });
    },
    info(obj: unknown, msg?: string) {
      entries.push({ level: "info", message: msg ?? "", bindings: obj });
    },
    warn(obj: unknown, msg?: string) {
      entries.push({ level: "warn", message: msg ?? "", bindings: obj });
    },
    error(obj: unknown, msg?: string) {
      entries.push({ level: "error", message: msg ?? "", bindings: obj });
    },
  } as unknown as Logger;

  return { logger, entries };
}

describe("GitHub App client (msw contract tests)", () => {
  it("fetches PR, diff, paginated files, tarball stream, file content, and comments", async () => {
    const requestMetrics: GithubRequestMetric[] = [];
    const rateLimitMetrics: GithubRateLimitMetric[] = [];
    const { logger, entries } = createSpyLogger();
    const secretToken = "ghs_secret_never_log_me_123";

    server.use(
      mockInstallationToken(secretToken),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/42`, () => {
        return HttpResponse.json(loadJsonFixture("pull-request.json"), {
          headers: { "x-ratelimit-remaining": "4990", "x-ratelimit-limit": "5000" },
        });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/compare/bbb...aaa`, ({ request }) => {
        expect(request.headers.get("accept")).toBe("application/vnd.github.diff");
        return new HttpResponse(loadFixture("compare-diff.diff"), {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/42/files`, ({ request }) => {
        const page = new URL(request.url).searchParams.get("page") ?? "1";
        if (page === "1") {
          return HttpResponse.json(loadJsonFixture("pull-files-page1.json"), {
            headers: {
              link: `<${BASE_URL}/repos/acme/web-app/pulls/42/files?per_page=100&page=2>; rel="next"`,
            },
          });
        }
        return HttpResponse.json(loadJsonFixture("pull-files-page2.json"));
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/tarball/aaa`, () => {
        return new HttpResponse(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]), {
          status: 200,
          headers: { "content-type": "application/gzip" },
        });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/contents/src/rate-limit.ts`, ({ request }) => {
        expect(new URL(request.url).searchParams.get("ref")).toBe("bbb");
        expect(request.headers.get("accept")).toBe("application/vnd.github.raw+json");
        return new HttpResponse(loadFixture("file-content.ts.txt"), {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/issues/42/comments`, ({ request }) => {
        const page = new URL(request.url).searchParams.get("page") ?? "1";
        if (page === "1") {
          return HttpResponse.json(loadJsonFixture("comments-page1.json"), {
            headers: {
              link: `<${BASE_URL}/repos/acme/web-app/issues/42/comments?per_page=100&page=2>; rel="next"`,
            },
          });
        }
        return HttpResponse.json(loadJsonFixture("comments-page2.json"));
      }),
      http.post(`${BASE_URL}/repos/acme/web-app/issues/42/comments`, async ({ request }) => {
        const payload = (await request.json()) as { body: string };
        return HttpResponse.json(
          {
            id: 9003,
            body: payload.body,
            user: { login: "pr-risk-analyzer[bot]", type: "Bot" },
            created_at: "2026-11-28T10:10:00Z",
            updated_at: "2026-11-28T10:10:00Z",
          },
          { status: 201 },
        );
      }),
      http.patch(`${BASE_URL}/repos/acme/web-app/issues/comments/9003`, async ({ request }) => {
        const payload = (await request.json()) as { body: string };
        return HttpResponse.json({
          id: 9003,
          body: payload.body,
          user: { login: "pr-risk-analyzer[bot]", type: "Bot" },
          created_at: "2026-11-28T10:10:00Z",
          updated_at: "2026-11-28T10:11:00Z",
        });
      }),
    );

    const app = createGithubApp({
      appId: 999,
      privateKey: TEST_PRIVATE_KEY,
      baseUrl: BASE_URL,
      requestRetries: 0,
      logger,
      metrics: {
        onRequest: (m) => requestMetrics.push(m),
        onRateLimit: (m) => rateLimitMetrics.push(m),
      },
    });

    const client = await app.getInstallationClient(INSTALLATION_ID);

    const pr = await client.getPullRequest({ owner: "acme", repo: "web-app", pullNumber: 42 });
    expect(pr.number).toBe(42);
    expect(pr.headSha).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(pr.isDraft).toBe(false);

    const diffResult = await client.compareDiff({
      owner: "acme",
      repo: "web-app",
      base: "bbb",
      head: "aaa",
    });
    expect(diffResult.diff).toContain("checkRateLimit");
    expect(diffResult.byteLength).toBeGreaterThan(0);

    const files = await client.listPullFiles({ owner: "acme", repo: "web-app", pullNumber: 42 });
    expect(files).toHaveLength(2);
    expect(files[1]?.previousFilename).toBe("src/old-rate-limit.test.ts");

    const tarballStream = await client.downloadTarballStream({
      owner: "acme",
      repo: "web-app",
      ref: "aaa",
    });
    const chunks: Buffer[] = [];
    for await (const chunk of tarballStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([0x1f, 0x8b, 0x08, 0x00]));

    const content = await client.getFileContent({
      owner: "acme",
      repo: "web-app",
      path: "src/rate-limit.ts",
      ref: "bbb",
    });
    expect(content).toContain("export function checkRateLimit");

    const comments = await client.listIssueComments({
      owner: "acme",
      repo: "web-app",
      pullNumber: 42,
    });
    expect(comments).toHaveLength(2);
    expect(comments[1]?.body).toContain("<!-- pr-risk-analyzer:v1 -->");

    const created = await client.createIssueComment({
      owner: "acme",
      repo: "web-app",
      pullNumber: 42,
      body: "initial comment",
    });
    expect(created.id).toBe(9003);

    const updated = await client.updateIssueComment({
      owner: "acme",
      repo: "web-app",
      commentId: 9003,
      body: "updated comment",
    });
    expect(updated.body).toBe("updated comment");

    expect(rateLimitMetrics.some((m) => m.remaining === 4990)).toBe(true);
    expect(
      requestMetrics.some(
        (m) => m.route === "GET /repos/{owner}/{repo}/pulls/{pull_number}" && m.status === 200,
      ),
    ).toBe(true);

    const serializedLogs = JSON.stringify(entries);
    expect(serializedLogs).not.toContain(secretToken);
  });

  it("refreshes installation token once on 401 and retries", async () => {
    let tokenIssueCount = 0;
    let prCallCount = 0;

    server.use(
      http.post(`${BASE_URL}/app/installations/${String(INSTALLATION_ID)}/access_tokens`, () => {
        tokenIssueCount += 1;
        return HttpResponse.json(
          {
            token: `ghs_token_${String(tokenIssueCount)}`,
            expires_at: "2099-01-01T00:00:00Z",
          },
          { status: 201 },
        );
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/42`, ({ request }) => {
        prCallCount += 1;
        const authHeader = request.headers.get("authorization");
        if (authHeader === "token ghs_token_1") {
          return HttpResponse.json({ message: "Bad credentials" }, { status: 401 });
        }
        return HttpResponse.json(loadJsonFixture("pull-request.json"));
      }),
    );

    const app = createGithubApp({
      appId: 999,
      privateKey: TEST_PRIVATE_KEY,
      baseUrl: BASE_URL,
      requestRetries: 0,
    });

    const client = await app.getInstallationClient(INSTALLATION_ID);
    const pr = await client.getPullRequest({ owner: "acme", repo: "web-app", pullNumber: 42 });

    expect(pr.number).toBe(42);
    expect(tokenIssueCount).toBe(2);
    expect(prCallCount).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it("throws UnauthorizedError when 401 persists after refresh", async () => {
    server.use(
      mockInstallationToken(),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/42`, () => {
        return HttpResponse.json({ message: "Bad credentials" }, { status: 401 });
      }),
    );

    const app = createGithubApp({
      appId: 999,
      privateKey: TEST_PRIVATE_KEY,
      baseUrl: BASE_URL,
      requestRetries: 0,
    });
    const client = await app.getInstallationClient(INSTALLATION_ID);

    await expect(
      client.getPullRequest({ owner: "acme", repo: "web-app", pullNumber: 42 }),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  }, 20_000);

  it("maps 404, 422 diff-too-large, 403 rate-limit, and 502 server errors", async () => {
    server.use(
      mockInstallationToken(),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/404`, () => {
        return HttpResponse.json({ message: "Not Found" }, { status: 404 });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/compare/bbb...toolarge`, () => {
        return HttpResponse.json(loadJsonFixture("diff-too-large-422.json"), { status: 422 });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/403`, () => {
        return HttpResponse.json(loadJsonFixture("rate-limit-403.json"), {
          status: 403,
          headers: {
            "retry-after": "60",
            "x-ratelimit-remaining": "0",
          },
        });
      }),
      http.get(`${BASE_URL}/repos/acme/web-app/pulls/502`, () => {
        return HttpResponse.json({ message: "Bad Gateway" }, { status: 502 });
      }),
    );

    const app = createGithubApp({
      appId: 999,
      privateKey: TEST_PRIVATE_KEY,
      baseUrl: BASE_URL,
      requestRetries: 0,
      maxInProcessRetryAfterSeconds: 2,
    });
    const client = await app.getInstallationClient(INSTALLATION_ID);

    await expect(
      client.getPullRequest({ owner: "acme", repo: "web-app", pullNumber: 404 }),
    ).rejects.toBeInstanceOf(NotFoundError);

    await expect(
      client.compareDiff({ owner: "acme", repo: "web-app", base: "bbb", head: "toolarge" }),
    ).rejects.toBeInstanceOf(DiffTooLargeError);

    try {
      await client.getPullRequest({ owner: "acme", repo: "web-app", pullNumber: 403 });
      expect.fail("Expected RateLimitedError");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(RateLimitedError);
      expect((error as RateLimitedError).retryAfterSeconds).toBe(60);
      expect((error as RateLimitedError).retryable).toBe(true);
    }

    try {
      await client.getPullRequest({ owner: "acme", repo: "web-app", pullNumber: 502 });
      expect.fail("Expected UpstreamError");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(UpstreamError);
      expect((error as UpstreamError).retryable).toBe(true);
    }
  });

  it("aborts compareDiff with DiffTooLargeError when diff exceeds maxDiffBytes", async () => {
    server.use(
      mockInstallationToken(),
      http.get(`${BASE_URL}/repos/acme/web-app/compare/bbb...bigstream`, () => {
        return new HttpResponse("a".repeat(200), {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }),
    );

    const app = createGithubApp({
      appId: 999,
      privateKey: TEST_PRIVATE_KEY,
      baseUrl: BASE_URL,
      maxDiffBytes: 100,
      requestRetries: 0,
    });
    const client = await app.getInstallationClient(INSTALLATION_ID);

    await expect(
      client.compareDiff({ owner: "acme", repo: "web-app", base: "bbb", head: "bigstream" }),
    ).rejects.toBeInstanceOf(DiffTooLargeError);
  });

  it("blocks SSRF attempts before making any HTTP requests", async () => {
    server.use(mockInstallationToken());
    const app = createGithubApp({
      appId: 999,
      privateKey: TEST_PRIVATE_KEY,
      baseUrl: BASE_URL,
      requestRetries: 0,
    });
    const client = await app.getInstallationClient(INSTALLATION_ID);

    await expect(
      client.getPullRequest({
        owner: "https://evil.example.com",
        repo: "web-app",
        pullNumber: 42,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      client.getFileContent({
        owner: "acme",
        repo: "web-app",
        path: "../../etc/passwd",
        ref: "main",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
