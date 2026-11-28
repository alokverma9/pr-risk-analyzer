import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeWebhookSignature } from "@pra/github";

const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../fixtures/webhooks",
);

/**
 * Loads a raw webhook fixture JSON file as UTF-8 bytes without re-serializing,
 * preserving exact formatting for signature verification tests.
 */
export function loadWebhookFixtureRaw(filename: string): Buffer {
  return readFileSync(path.join(FIXTURES_DIR, filename));
}

/**
 * Computes a valid `X-Hub-Signature-256` header over raw payload bytes.
 */
export function signPayload(rawBody: Buffer | string, secret: string): string {
  return computeWebhookSignature(rawBody, secret);
}
