import { describe, expect, it } from "vitest";
import { computeWebhookSignature, verifyWebhookSignature } from "./webhook-signature.js";

describe("verifyWebhookSignature", () => {
  // Official test vector from GitHub webhook validation documentation
  const GITHUB_DOCS_SECRET = "It's a Secret to Everybody";
  const GITHUB_DOCS_PAYLOAD = "Hello, World!";
  const GITHUB_DOCS_SIGNATURE =
    "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

  it("matches the official GitHub documentation test vector", () => {
    expect(computeWebhookSignature(GITHUB_DOCS_PAYLOAD, GITHUB_DOCS_SECRET)).toBe(
      GITHUB_DOCS_SIGNATURE,
    );

    expect(
      verifyWebhookSignature({
        rawBody: Buffer.from(GITHUB_DOCS_PAYLOAD, "utf8"),
        header: GITHUB_DOCS_SIGNATURE,
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(true);
  });

  it("accepts a Buffer or string payload signed with the active secret", () => {
    const raw = Buffer.from('{"action":"opened"}', "utf8");
    const sig = computeWebhookSignature(raw, "current-secret");

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: sig,
        secrets: ["current-secret"],
      }),
    ).toBe(true);
  });

  it("supports secret rotation with current and previous secrets", () => {
    const raw = Buffer.from('{"zen":"Design for failure."}', "utf8");
    const signedWithPrevious = computeWebhookSignature(raw, "previous-secret");
    const signedWithCurrent = computeWebhookSignature(raw, "current-secret");

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: signedWithPrevious,
        secrets: ["current-secret", "previous-secret"],
      }),
    ).toBe(true);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: signedWithCurrent,
        secrets: ["current-secret", "previous-secret"],
      }),
    ).toBe(true);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: signedWithPrevious,
        secrets: ["current-secret"],
      }),
    ).toBe(false);
  });

  it("rejects tampered payloads, including whitespace-only changes", () => {
    const original = Buffer.from('{"a":1,"b":2}', "utf8");
    const tamperedOneByte = Buffer.from('{"a":1,"b":3}', "utf8");
    const reserialized = Buffer.from('{ "a": 1, "b": 2 }', "utf8");
    const sig = computeWebhookSignature(original, "my-secret");

    expect(
      verifyWebhookSignature({
        rawBody: tamperedOneByte,
        header: sig,
        secrets: ["my-secret"],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: reserialized,
        header: sig,
        secrets: ["my-secret"],
      }),
    ).toBe(false);
  });

  it("rejects undefined, empty, missing-prefix, wrong-length, and uppercase-hex signatures", () => {
    const raw = Buffer.from(GITHUB_DOCS_PAYLOAD, "utf8");

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: undefined,
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: "",
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: GITHUB_DOCS_SIGNATURE.replace("sha256=", ""),
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: "sha256=deadbeef",
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: `${GITHUB_DOCS_SIGNATURE}00`,
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: `sha256=${GITHUB_DOCS_SIGNATURE.slice("sha256=".length).toUpperCase()}`,
        secrets: [GITHUB_DOCS_SECRET],
      }),
    ).toBe(false);
  });

  it("ignores empty secret entries and rejects when no valid secret matches", () => {
    const raw = Buffer.from(GITHUB_DOCS_PAYLOAD, "utf8");

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: GITHUB_DOCS_SIGNATURE,
        secrets: ["", GITHUB_DOCS_SECRET],
      }),
    ).toBe(true);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: GITHUB_DOCS_SIGNATURE,
        secrets: [""],
      }),
    ).toBe(false);

    expect(
      verifyWebhookSignature({
        rawBody: raw,
        header: GITHUB_DOCS_SIGNATURE,
        secrets: [],
      }),
    ).toBe(false);
  });
});
