import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { DEFAULT_MAX_DIFF_BYTES, UpstreamError } from "@pra/shared";
import type { Octokit } from "octokit";
import { z } from "zod";
import { DiffTooLargeError, mapGithubError, type GithubErrorContext } from "./errors.js";
import {
  buildCompareDiffPath,
  buildFileContentPath,
  buildIssueCommentPath,
  buildIssueCommentsPath,
  buildPullFilesPath,
  buildPullRequestPath,
  buildTarballPath,
} from "./url-builder.js";

const githubPullRequestSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().optional().default(false),
  merged: z.boolean().optional().default(false),
  title: z.string(),
  head: z.object({
    sha: z.string().min(1),
    ref: z.string().min(1),
  }),
  base: z.object({
    sha: z.string().min(1),
    ref: z.string().min(1),
  }),
});

const githubPullFileSchema = z.object({
  filename: z.string().min(1),
  status: z.string().min(1),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changes: z.number().int().nonnegative(),
  patch: z.string().optional(),
  previous_filename: z.string().optional(),
});

const githubIssueCommentSchema = z.object({
  id: z.number().int().positive(),
  body: z.string().nullable().default(""),
  user: z
    .object({
      login: z.string().min(1),
      type: z.string().min(1),
    })
    .nullable(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});

export interface RepoTarget {
  owner: string;
  repo: string;
}

export interface PullRequestTarget extends RepoTarget {
  pullNumber: number;
}

export interface CompareDiffParams extends RepoTarget {
  base: string;
  head: string;
}

export interface TarballParams extends RepoTarget {
  ref: string;
}

export interface FileContentParams extends RepoTarget {
  path: string;
  ref: string;
}

export interface CreateIssueCommentParams extends PullRequestTarget {
  body: string;
}

export interface UpdateIssueCommentParams extends RepoTarget {
  commentId: number;
  body: string;
}

export interface GithubPullRequest {
  number: number;
  state: "open" | "closed";
  isDraft: boolean;
  isMerged: boolean;
  title: string;
  headSha: string;
  headRef: string;
  baseSha: string;
  baseRef: string;
}

export interface GithubDiffResult {
  diff: string;
  byteLength: number;
}

export interface GithubPullFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string | undefined;
  previousFilename?: string | undefined;
}

export interface GithubIssueComment {
  id: number;
  body: string;
  userLogin: string | null;
  userType: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GithubInstallationClient {
  getPullRequest(params: PullRequestTarget): Promise<GithubPullRequest>;
  compareDiff(params: CompareDiffParams): Promise<GithubDiffResult>;
  listPullFiles(params: PullRequestTarget): Promise<GithubPullFile[]>;
  downloadTarballStream(params: TarballParams): Promise<Readable>;
  getFileContent(params: FileContentParams): Promise<string>;
  listIssueComments(params: PullRequestTarget): Promise<GithubIssueComment[]>;
  createIssueComment(params: CreateIssueCommentParams): Promise<GithubIssueComment>;
  updateIssueComment(params: UpdateIssueCommentParams): Promise<GithubIssueComment>;
}

export interface CreateInstallationClientOptions {
  octokit: Octokit;
  maxDiffBytes?: number | undefined;
  nowSeconds?: (() => number) | undefined;
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null) {
    for (const [key, value] of Object.entries(error)) {
      if (key === "status" && typeof value === "number") {
        return value;
      }
    }
  }
  return undefined;
}

async function executeWithTokenRefresh<T>(
  octokit: Octokit,
  operation: () => Promise<T>,
  errorContext: GithubErrorContext,
): Promise<T> {
  try {
    return await operation();
  } catch (firstError: unknown) {
    if (getHttpStatus(firstError) === 401) {
      try {
        await octokit.auth({ type: "installation", refresh: true });
        return await operation();
      } catch (retryError: unknown) {
        throw mapGithubError(retryError, errorContext);
      }
    }
    throw mapGithubError(firstError, errorContext);
  }
}

function getHeaderNumber(
  headers: Record<string, unknown> | undefined,
  name: string,
): number | undefined {
  if (!headers) {
    return undefined;
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
    }
  }
  return undefined;
}

async function readBoundedDiffBody(data: unknown, maxDiffBytes: number): Promise<GithubDiffResult> {
  if (typeof data === "string") {
    const byteLength = Buffer.byteLength(data, "utf8");
    if (byteLength > maxDiffBytes) {
      throw new DiffTooLargeError(
        `Diff size (${String(byteLength)} bytes) exceeds cap of ${String(maxDiffBytes)} bytes`,
      );
    }
    return { diff: data, byteLength };
  }

  if (data instanceof ArrayBuffer) {
    if (data.byteLength > maxDiffBytes) {
      throw new DiffTooLargeError(
        `Diff size (${String(data.byteLength)} bytes) exceeds cap of ${String(maxDiffBytes)} bytes`,
      );
    }
    return {
      diff: Buffer.from(data).toString("utf8"),
      byteLength: data.byteLength,
    };
  }

  if (data !== null && typeof data === "object" && "getReader" in data) {
    const reader = (data as ReadableStream<Uint8Array>).getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        totalBytes += value.byteLength;
        if (totalBytes > maxDiffBytes) {
          await reader.cancel("diff_too_large").catch(() => undefined);
          throw new DiffTooLargeError(`Diff size exceeds cap of ${String(maxDiffBytes)} bytes`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } finally {
      reader.releaseLock();
    }

    return {
      diff: Buffer.concat(chunks, totalBytes).toString("utf8"),
      byteLength: totalBytes,
    };
  }

  throw new UpstreamError("Unexpected GitHub diff response body", {
    httpStatus: 502,
    retryable: true,
  });
}

function toCommentModel(raw: z.infer<typeof githubIssueCommentSchema>): GithubIssueComment {
  return {
    id: raw.id,
    body: raw.body ?? "",
    userLogin: raw.user?.login ?? null,
    userType: raw.user?.type ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function validateResponse<T>(schema: z.ZodType<T>, data: unknown, label: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new UpstreamError(`Invalid GitHub API ${label} response`, {
      httpStatus: 502,
      retryable: false,
      cause: parsed.error,
    });
  }
  return parsed.data;
}

/**
 * Creates a typed, SSRF-guarded GitHub client bound to an installation-scoped Octokit.
 * Every request path is constructed from validated owner/repo/number/sha parameters.
 */
export function createInstallationClient(
  options: CreateInstallationClientOptions,
): GithubInstallationClient {
  const { octokit } = options;
  const maxDiffBytes = options.maxDiffBytes ?? DEFAULT_MAX_DIFF_BYTES;
  const errorContext: GithubErrorContext = { nowSeconds: options.nowSeconds };

  return {
    async getPullRequest({ owner, repo, pullNumber }) {
      const path = buildPullRequestPath(owner, repo, pullNumber);
      const response = await executeWithTokenRefresh(
        octokit,
        () => octokit.request(`GET ${path}`),
        errorContext,
      );
      const parsed = validateResponse(githubPullRequestSchema, response.data, "pull request");
      return {
        number: parsed.number,
        state: parsed.state,
        isDraft: parsed.draft,
        isMerged: parsed.merged,
        title: parsed.title,
        headSha: parsed.head.sha,
        headRef: parsed.head.ref,
        baseSha: parsed.base.sha,
        baseRef: parsed.base.ref,
      };
    },

    async compareDiff({ owner, repo, base, head }) {
      const path = buildCompareDiffPath(owner, repo, base, head);
      const response = await executeWithTokenRefresh(
        octokit,
        () =>
          octokit.request(`GET ${path}`, {
            headers: { accept: "application/vnd.github.diff" },
            request: { parseSuccessResponseBody: false },
          }),
        { ...errorContext, isDiffRequest: true },
      );

      const contentLength = getHeaderNumber(response.headers, "content-length");
      if (contentLength !== undefined && contentLength > maxDiffBytes) {
        if (
          response.data !== null &&
          typeof response.data === "object" &&
          "cancel" in response.data &&
          typeof (response.data as { cancel?: unknown }).cancel === "function"
        ) {
          await (response.data as ReadableStream<Uint8Array>).cancel().catch(() => undefined);
        }
        throw new DiffTooLargeError(
          `Diff Content-Length (${String(contentLength)} bytes) exceeds cap of ${String(maxDiffBytes)} bytes`,
        );
      }

      return readBoundedDiffBody(response.data, maxDiffBytes);
    },

    async listPullFiles({ owner, repo, pullNumber }) {
      const path = buildPullFilesPath(owner, repo, pullNumber);
      const items = await executeWithTokenRefresh(
        octokit,
        () => octokit.paginate(`GET ${path}`, { per_page: 100 }),
        { ...errorContext, isDiffRequest: true },
      );
      const parsed = validateResponse(z.array(githubPullFileSchema), items, "pull files");
      return parsed.map((file) => ({
        filename: file.filename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
        patch: file.patch,
        previousFilename: file.previous_filename,
      }));
    },

    async downloadTarballStream({ owner, repo, ref }) {
      const path = buildTarballPath(owner, repo, ref);
      const response = await executeWithTokenRefresh(
        octokit,
        () =>
          octokit.request(`GET ${path}`, {
            request: { parseSuccessResponseBody: false },
          }),
        errorContext,
      );

      const body: unknown = response.data;
      if (body instanceof Readable) {
        return body;
      }
      if (body !== null && typeof body === "object" && "getReader" in body) {
        return Readable.fromWeb(body as WebReadableStream<Uint8Array>);
      }
      if (typeof body === "string") {
        return Readable.from([Buffer.from(body, "utf8")]);
      }
      if (body instanceof ArrayBuffer) {
        return Readable.from([Buffer.from(body)]);
      }

      throw new UpstreamError("GitHub tarball response did not contain a readable body", {
        httpStatus: 502,
        retryable: true,
      });
    },

    async getFileContent({ owner, repo, path, ref }) {
      const requestPath = buildFileContentPath(owner, repo, path, ref);
      const response = await executeWithTokenRefresh(
        octokit,
        () =>
          octokit.request(`GET ${requestPath}`, {
            headers: { accept: "application/vnd.github.raw+json" },
          }),
        errorContext,
      );

      const data: unknown = response.data;
      if (typeof data === "string") {
        return data;
      }
      if (data instanceof ArrayBuffer) {
        return Buffer.from(data).toString("utf8");
      }

      throw new UpstreamError("GitHub file content response was not raw text", {
        httpStatus: 502,
        retryable: false,
      });
    },

    async listIssueComments({ owner, repo, pullNumber }) {
      const path = buildIssueCommentsPath(owner, repo, pullNumber);
      const items = await executeWithTokenRefresh(
        octokit,
        () => octokit.paginate(`GET ${path}`, { per_page: 100 }),
        errorContext,
      );
      const parsed = validateResponse(z.array(githubIssueCommentSchema), items, "issue comments");
      return parsed.map(toCommentModel);
    },

    async createIssueComment({ owner, repo, pullNumber, body }) {
      const path = buildIssueCommentsPath(owner, repo, pullNumber);
      const response = await executeWithTokenRefresh(
        octokit,
        () => octokit.request(`POST ${path}`, { body }),
        errorContext,
      );
      const parsed = validateResponse(githubIssueCommentSchema, response.data, "created comment");
      return toCommentModel(parsed);
    },

    async updateIssueComment({ owner, repo, commentId, body }) {
      const path = buildIssueCommentPath(owner, repo, commentId);
      const response = await executeWithTokenRefresh(
        octokit,
        () => octokit.request(`PATCH ${path}`, { body }),
        errorContext,
      );
      const parsed = validateResponse(githubIssueCommentSchema, response.data, "updated comment");
      return toCommentModel(parsed);
    },
  };
}
