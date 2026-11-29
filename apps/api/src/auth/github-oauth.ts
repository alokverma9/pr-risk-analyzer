import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { UnauthorizedError, UpstreamError } from "@pra/shared";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_API_BASE_URL = "https://api.github.com";
const MAX_OAUTH_REPOS = 1000;
const PAGE_SIZE = 100;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
});

const tokenErrorResponseSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

const githubUserSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  avatar_url: z.url(),
});

const userInstallationsSchema = z.object({
  total_count: z.number().int().nonnegative(),
  installations: z.array(
    z.object({
      id: z.number().int().positive(),
    }),
  ),
});

const installationReposSchema = z.object({
  total_count: z.number().int().nonnegative(),
  repositories: z.array(
    z.object({
      id: z.number().int().positive(),
    }),
  ),
});

export interface OAuthUserResult {
  userId: string;
  login: string;
  avatarUrl: string;
  repoIds: readonly bigint[];
}

export interface GitHubOAuthClient {
  buildAuthorizeUrl(params: { state: string; codeChallenge: string }): string;
  exchangeCodeAndFetchUser(params: {
    code: string;
    codeVerifier: string;
  }): Promise<OAuthUserResult>;
}

export interface GitHubOAuthClientOptions {
  clientId: string;
  clientSecret: string;
  publicBaseUrl: string;
  fetchFn?: typeof fetch | undefined;
}

/** Generates a 256-bit URL-safe OAuth state parameter. */
export function generateOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

/** Generates a 256-bit URL-safe PKCE code verifier. */
export function generateCodeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

/** Computes the S256 PKCE code challenge for a verifier. */
export function computeCodeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

async function fetchGitHubJson<T>(
  fetchFn: typeof fetch,
  url: string,
  accessToken: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = await fetchFn(url, {
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "pr-risk-analyzer",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (response.status === 401) {
    throw new UnauthorizedError("GitHub user token rejected");
  }
  if (!response.ok) {
    throw new UpstreamError(`GitHub API request failed with status ${String(response.status)}`);
  }

  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new UpstreamError("Invalid response from GitHub API");
  }
  return parsed.data;
}

async function fetchAccessibleRepoIds(
  fetchFn: typeof fetch,
  accessToken: string,
): Promise<bigint[]> {
  const installationIds: number[] = [];
  let page = 1;

  for (;;) {
    const data = await fetchGitHubJson(
      fetchFn,
      `${GITHUB_API_BASE_URL}/user/installations?per_page=${String(PAGE_SIZE)}&page=${String(page)}`,
      accessToken,
      userInstallationsSchema,
    );
    for (const inst of data.installations) {
      installationIds.push(inst.id);
    }
    if (data.installations.length < PAGE_SIZE || installationIds.length >= data.total_count) {
      break;
    }
    page += 1;
  }

  const repoIdSet = new Set<bigint>();
  for (const installationId of installationIds) {
    if (repoIdSet.size >= MAX_OAUTH_REPOS) {
      break;
    }

    let repoPage = 1;
    for (;;) {
      const data = await fetchGitHubJson(
        fetchFn,
        `${GITHUB_API_BASE_URL}/user/installations/${String(installationId)}/repositories?per_page=${String(PAGE_SIZE)}&page=${String(repoPage)}`,
        accessToken,
        installationReposSchema,
      );
      for (const repo of data.repositories) {
        repoIdSet.add(BigInt(repo.id));
        if (repoIdSet.size >= MAX_OAUTH_REPOS) {
          break;
        }
      }
      if (repoIdSet.size >= MAX_OAUTH_REPOS || data.repositories.length < PAGE_SIZE) {
        break;
      }
      repoPage += 1;
    }
  }

  return Array.from(repoIdSet);
}

/**
 * Creates a GitHub OAuth client implementing Authorization Code + PKCE.
 * User access tokens are kept strictly in memory for the duration of the callback
 * and are never persisted or returned.
 */
export function createGitHubOAuthClient(options: GitHubOAuthClientOptions): GitHubOAuthClient {
  const fetchFn = options.fetchFn ?? fetch;
  const redirectUri = `${options.publicBaseUrl.replace(/\/+$/, "")}/auth/github/callback`;

  return {
    buildAuthorizeUrl({ state, codeChallenge }): string {
      const url = new URL(GITHUB_AUTHORIZE_URL);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    },

    async exchangeCodeAndFetchUser({ code, codeVerifier }): Promise<OAuthUserResult> {
      const tokenResponse = await fetchFn(GITHUB_TOKEN_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "pr-risk-analyzer",
        },
        body: JSON.stringify({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      });

      if (!tokenResponse.ok) {
        throw new UpstreamError(
          `GitHub OAuth token exchange failed with status ${String(tokenResponse.status)}`,
        );
      }

      const tokenBody: unknown = await tokenResponse.json();
      const parsedToken = tokenResponseSchema.safeParse(tokenBody);
      if (!parsedToken.success) {
        const parsedErr = tokenErrorResponseSchema.safeParse(tokenBody);
        if (parsedErr.success) {
          throw new UnauthorizedError("GitHub OAuth authorization failed");
        }
        throw new UpstreamError("Invalid token response from GitHub OAuth");
      }

      // Token stays strictly local to this function call and is discarded on return.
      const accessToken = parsedToken.data.access_token;

      const user = await fetchGitHubJson(
        fetchFn,
        `${GITHUB_API_BASE_URL}/user`,
        accessToken,
        githubUserSchema,
      );
      const repoIds = await fetchAccessibleRepoIds(fetchFn, accessToken);

      return {
        userId: String(user.id),
        login: user.login,
        avatarUrl: user.avatar_url,
        repoIds,
      };
    },
  };
}
