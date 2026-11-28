import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { type AppConfig, type Logger, ValidationError } from "@pra/shared";
import { type Prisma, PrismaClient } from "./generated/prisma/client.js";

/** Maximum signed 64-bit integer accepted by PostgreSQL BIGINT columns. */
export const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

const DECIMAL_ID_PATTERN = /^(?:0|[1-9]\d*)$/;

export type DbConfig = Pick<AppConfig, "DATABASE_URL">;

export interface CreateDbOptions {
  maxConnections?: number | undefined;
  logger?: Logger | undefined;
}

/** Prisma client or active transaction client accepted by all repository functions. */
export type DbClient = PrismaClient | Prisma.TransactionClient;

export interface Database {
  readonly client: PrismaClient;
  ping(): Promise<void>;
  disconnect(): Promise<void>;
}

/**
 * Converts a PostgreSQL BigInt GitHub identifier to its decimal string API representation.
 */
export function toApiId(id: bigint): string {
  return id.toString(10);
}

/**
 * Parses and validates a decimal string API identifier into a signed 64-bit BigInt.
 * Throws a ValidationError if the input is malformed or outside PostgreSQL BIGINT bounds.
 */
export function fromApiId(value: string): bigint {
  if (!DECIMAL_ID_PATTERN.test(value)) {
    throw new ValidationError("Invalid numeric identifier", {
      detail: "Expected a non-negative base-10 integer string",
    });
  }

  const parsed = BigInt(value);
  if (parsed > MAX_PG_BIGINT) {
    throw new ValidationError("Numeric identifier exceeds 64-bit signed integer range");
  }

  return parsed;
}

/**
 * Creates a Prisma database handle backed by a pg connection pool and `@prisma/adapter-pg`.
 */
export function createDb(config: DbConfig, options?: CreateDbOptions): Database {
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    ...(options?.maxConnections !== undefined ? { max: options.maxConnections } : {}),
  });

  pool.on("error", (error: Error) => {
    options?.logger?.error({ err: error }, "Unexpected PostgreSQL pool error");
  });

  const adapter = new PrismaPg(pool, { disposeExternalPool: true });
  const client = new PrismaClient({ adapter });

  let disconnected = false;

  return {
    client,
    async ping(): Promise<void> {
      await client.$queryRaw`SELECT 1`;
    },
    async disconnect(): Promise<void> {
      if (disconnected) {
        return;
      }
      disconnected = true;
      await client.$disconnect();
    },
  };
}

let singletonDb: Database | undefined;

/**
 * Returns the process-wide Database singleton, creating it on first access.
 */
export function getDb(config: DbConfig, options?: CreateDbOptions): Database {
  singletonDb ??= createDb(config, options);
  return singletonDb;
}

/**
 * Disconnects and clears the process-wide Database singleton during graceful shutdown or tests.
 */
export async function disconnectSingletonDb(): Promise<void> {
  if (singletonDb === undefined) {
    return;
  }
  const current = singletonDb;
  singletonDb = undefined;
  await current.disconnect();
}
