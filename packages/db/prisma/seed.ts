import { createLogger } from "@pra/shared";
import { createDb } from "../src/index.js";
import { assertNotProduction, seedDatabase } from "../src/seed.js";

async function main(): Promise<void> {
  assertNotProduction();

  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new Error("DATABASE_URL is required to run the seed script");
  }

  const logger = createLogger({
    level: "info",
    pretty: process.env["NODE_ENV"] !== "production",
  });
  const db = createDb({ DATABASE_URL: databaseUrl }, { logger });

  try {
    await seedDatabase(db, logger);
  } finally {
    await db.disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown seed error";
  process.stderr.write(`Seed failed: ${message}\n`);
  process.exit(1);
});
