import { z } from "zod";

const sha40Schema = z
  .string()
  .regex(/^[0-9a-f]{40}$/, "Expected a 40-character lowercase hexadecimal SHA");

const githubIdSchema = z
  .number()
  .int()
  .positive()
  .transform((value) => BigInt(value));

export const deliveryIdSchema = z.uuid();

export const pingWebhookSchema = z
  .object({
    zen: z.string().optional(),
    hook_id: z.number().int().optional(),
  })
  .loose();

export const pullRequestWebhookSchema = z.object({
  action: z.string().min(1),
  number: z.number().int().positive(),
  pull_request: z.object({
    title: z.string(),
    draft: z.boolean().default(false),
    state: z.enum(["open", "closed"]),
    merged: z.boolean().optional().default(false),
    user: z
      .object({
        login: z.string().min(1),
      })
      .nullable()
      .optional(),
    base: z.object({
      ref: z.string().min(1),
      sha: sha40Schema,
    }),
    head: z.object({
      ref: z.string().min(1),
      sha: sha40Schema,
    }),
  }),
  repository: z.object({
    id: githubIdSchema,
    full_name: z.string().min(1),
    default_branch: z.string().min(1).default("main"),
    private: z.boolean(),
    owner: z
      .object({
        login: z.string().min(1),
        type: z.string().min(1).optional(),
      })
      .optional(),
  }),
  installation: z.object({
    id: githubIdSchema,
  }),
});

export type PullRequestWebhookPayload = z.infer<typeof pullRequestWebhookSchema>;

const installationRepoItemSchema = z.object({
  id: githubIdSchema,
  full_name: z.string().min(1),
  private: z.boolean(),
  default_branch: z.string().min(1).optional(),
});

export const installationWebhookSchema = z.object({
  action: z.string().min(1),
  installation: z.object({
    id: githubIdSchema,
    account: z.object({
      login: z.string().min(1),
      type: z.string().min(1),
    }),
  }),
  repositories: z.array(installationRepoItemSchema).optional().default([]),
});

export type InstallationWebhookPayload = z.infer<typeof installationWebhookSchema>;

export const installationRepositoriesWebhookSchema = z.object({
  action: z.string().min(1),
  installation: z.object({
    id: githubIdSchema,
    account: z.object({
      login: z.string().min(1),
      type: z.string().min(1),
    }),
  }),
  repositories_added: z.array(installationRepoItemSchema).optional().default([]),
  repositories_removed: z
    .array(
      z.object({
        id: githubIdSchema,
        full_name: z.string().min(1).optional(),
      }),
    )
    .optional()
    .default([]),
});

export type InstallationRepositoriesWebhookPayload = z.infer<
  typeof installationRepositoriesWebhookSchema
>;

export const webhookResponseSchema = z.union([
  z.object({ status: z.literal("pong") }),
  z.object({ status: z.literal("accepted"), runId: z.uuid().optional() }),
  z.object({ status: z.literal("duplicate") }),
  z.object({ status: z.literal("ignored"), reason: z.string().min(1) }),
]);

export type WebhookResponse = z.infer<typeof webhookResponseSchema>;
