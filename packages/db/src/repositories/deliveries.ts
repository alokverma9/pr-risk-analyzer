import type { DbClient } from "../client.js";
import { type DeliveryStatus, Prisma, type WebhookDelivery } from "../generated/prisma/client.js";

export interface InsertDeliveryInput {
  deliveryId: string;
  event: string;
  action?: string | null | undefined;
  installationId?: bigint | null | undefined;
  repositoryId?: bigint | null | undefined;
  payloadSha256: string;
  payload?: Prisma.InputJsonValue | null | undefined;
  status?: DeliveryStatus | undefined;
}

export interface MarkDeliveryStatusInput {
  deliveryId: string;
  status: DeliveryStatus;
  errorMessage?: string | null | undefined;
  processedAt?: Date | null | undefined;
}

function toNullableJson(
  value: Prisma.InputJsonValue | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value === null ? Prisma.DbNull : value;
}

/**
 * Inserts a webhook delivery row if absent, deduplicating on `delivery_id`.
 * Returns `{ inserted: false }` when the delivery was already recorded.
 */
export async function insertIfAbsent(
  db: DbClient,
  input: InsertDeliveryInput,
): Promise<{ inserted: boolean }> {
  const payload = toNullableJson(input.payload);

  const result = await db.webhookDelivery.createMany({
    data: [
      {
        deliveryId: input.deliveryId,
        event: input.event,
        action: input.action ?? null,
        installationId: input.installationId ?? null,
        repositoryId: input.repositoryId ?? null,
        payloadSha256: input.payloadSha256,
        ...(payload !== undefined ? { payload } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
    ],
    skipDuplicates: true,
  });

  return { inserted: result.count > 0 };
}

/**
 * Updates the lifecycle status and optional error/processed timestamps for a delivery.
 */
export async function markStatus(
  db: DbClient,
  input: MarkDeliveryStatusInput,
): Promise<WebhookDelivery | null> {
  const updated = await db.webhookDelivery.updateManyAndReturn({
    where: { deliveryId: input.deliveryId },
    data: {
      status: input.status,
      ...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}),
      ...(input.processedAt !== undefined ? { processedAt: input.processedAt } : {}),
    },
  });

  return updated[0] ?? null;
}
