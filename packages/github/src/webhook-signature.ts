import { createHmac, timingSafeEqual } from "node:crypto";

export const WEBHOOK_SIGNATURE_PREFIX = "sha256=";

export interface VerifyWebhookSignatureInput {
  rawBody: Buffer | Uint8Array | string;
  header: string | undefined;
  secrets: readonly string[];
}

/**
 * Computes the GitHub `X-Hub-Signature-256` header value (`sha256=<lowercase-hex>`)
 * over the exact raw request payload.
 */
export function computeWebhookSignature(
  rawBody: Buffer | Uint8Array | string,
  secret: string,
): string {
  const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `${WEBHOOK_SIGNATURE_PREFIX}${digest}`;
}

/**
 * Verifies a GitHub `X-Hub-Signature-256` header against raw payload bytes using
 * constant-time `timingSafeEqual` with an explicit length check.
 * Supports secret rotation by accepting either the current or previous secret.
 */
export function verifyWebhookSignature(input: VerifyWebhookSignatureInput): boolean {
  const { rawBody, header, secrets } = input;
  if (header === undefined || !header.startsWith(WEBHOOK_SIGNATURE_PREFIX)) {
    return false;
  }

  const actualBuffer = Buffer.from(header, "utf8");
  let matched = false;

  for (const secret of secrets) {
    if (secret.length === 0) {
      continue;
    }

    const expected = computeWebhookSignature(rawBody, secret);
    const expectedBuffer = Buffer.from(expected, "utf8");

    if (
      expectedBuffer.length === actualBuffer.length &&
      timingSafeEqual(expectedBuffer, actualBuffer)
    ) {
      matched = true;
    }
  }

  return matched;
}
