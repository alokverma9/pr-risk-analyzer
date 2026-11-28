import { deliveries, type DbClient } from "@pra/db";
import {
  type Logger,
  RETENTION_DELIVERY_MAX_AGE_DAYS,
  RETENTION_PAYLOAD_MAX_AGE_DAYS,
} from "@pra/shared";

const MS_PER_DAY = 86_400_000;

export interface RunRetentionOptions {
  payloadMaxAgeDays?: number | undefined;
  deliveryMaxAgeDays?: number | undefined;
  now?: (() => Date) | undefined;
}

export interface RetentionResult {
  nulledPayloads: number;
  deletedDeliveries: number;
}

/**
 * Enforces webhook delivery retention (SECURITY D-03):
 * - Nulls out `payload` JSON after 30 days.
 * - Deletes `webhook_deliveries` rows after 90 days.
 */
export async function runRetention(
  db: DbClient,
  logger: Logger,
  options?: RunRetentionOptions,
): Promise<RetentionResult> {
  const now = options?.now?.() ?? new Date();
  const payloadMaxAgeDays = options?.payloadMaxAgeDays ?? RETENTION_PAYLOAD_MAX_AGE_DAYS;
  const deliveryMaxAgeDays = options?.deliveryMaxAgeDays ?? RETENTION_DELIVERY_MAX_AGE_DAYS;

  const payloadCutoff = new Date(now.getTime() - payloadMaxAgeDays * MS_PER_DAY);
  const deliveryCutoff = new Date(now.getTime() - deliveryMaxAgeDays * MS_PER_DAY);

  const nulledPayloads = await deliveries.nullExpiredPayloads(db, payloadCutoff);
  const deletedDeliveries = await deliveries.deleteExpiredDeliveries(db, deliveryCutoff);

  logger.info({ nulledPayloads, deletedDeliveries }, "Completed webhook delivery retention job");

  return { nulledPayloads, deletedDeliveries };
}
