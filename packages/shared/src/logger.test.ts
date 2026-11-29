import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createChildLogger, createLogger, runWithLogContext } from "./index.js";

function createMemoryLogStream(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      callback();
    },
  });

  return {
    stream,
    lines: () =>
      chunks
        .join("")
        .trim()
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe("createLogger", () => {
  it("redacts sensitive fields at top-level, nested, and request header paths", () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: "info", destination: stream });

    const canaries = [
      "Bearer canary-auth-header",
      "canary-cookie-session",
      "canary-top-token",
      "canary-nested-token",
      "canary-private-key",
      "canary-secret-value",
      "canary-password-value",
      "canary-api-key-value",
    ];

    logger.info(
      {
        authorization: canaries[0],
        cookie: canaries[1],
        token: canaries[2],
        privateKey: canaries[4],
        secret: canaries[5],
        password: canaries[6],
        apiKey: canaries[7],
        nested: {
          token: canaries[3],
          privateKey: canaries[4],
          secret: canaries[5],
          password: canaries[6],
        },
        req: {
          headers: {
            authorization: canaries[0],
            cookie: canaries[1],
          },
        },
        safeField: "visible-value",
      },
      "checking redaction",
    );

    const parsed = lines();
    expect(parsed).toHaveLength(1);
    const entry = parsed[0];
    expect(entry).toBeDefined();
    expect(entry?.["safeField"]).toBe("visible-value");
    expect(entry?.["authorization"]).toBe("[REDACTED]");
    expect(entry?.["cookie"]).toBe("[REDACTED]");
    expect(entry?.["token"]).toBe("[REDACTED]");
    expect(entry?.["privateKey"]).toBe("[REDACTED]");
    expect(entry?.["secret"]).toBe("[REDACTED]");
    expect(entry?.["password"]).toBe("[REDACTED]");
    expect(entry?.["apiKey"]).toBe("[REDACTED]");

    const serialized = JSON.stringify(entry);
    for (const canary of canaries) {
      expect(serialized).not.toContain(canary);
    }
  });

  it("attaches correlation context on child loggers while omitting undefined fields", () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: "info", destination: stream });
    const child = createChildLogger(logger, {
      requestId: "req-123",
      deliveryId: "del-456",
      runId: "run-789",
      repo: "acme/api",
      prNumber: 42,
      ignoredUndefined: undefined,
    });

    child.info("pipeline started");

    const parsed = lines();
    expect(parsed).toHaveLength(1);
    const entry = parsed[0];
    expect(entry).toMatchObject({
      requestId: "req-123",
      deliveryId: "del-456",
      runId: "run-789",
      repo: "acme/api",
      prNumber: 42,
      msg: "pipeline started",
    });
    expect(entry).not.toHaveProperty("ignoredUndefined");
  });

  it("supports custom base bindings and pretty transport option", () => {
    const { stream, lines } = createMemoryLogStream();
    const loggerWithBase = createLogger({
      level: "debug",
      base: { service: "api" },
      destination: stream,
    });
    loggerWithBase.debug("booted");

    const parsed = lines();
    expect(parsed[0]).toMatchObject({ service: "api", msg: "booted" });

    const prettyLogger = createLogger({ level: "silent", pretty: true });
    expect(prettyLogger.level).toBe("silent");
  });

  it("injects AsyncLocalStorage correlation context into logs via runWithLogContext", async () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: "info", destination: stream });

    await runWithLogContext(
      {
        deliveryId: "del-async-1",
        runId: "run-async-2",
        repo: "acme/widget",
        prNumber: 99,
      },
      async () => {
        await Promise.resolve();
        logger.info("inside async context");
      },
    );

    const parsed = lines();
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      deliveryId: "del-async-1",
      runId: "run-async-2",
      repo: "acme/widget",
      prNumber: 99,
      msg: "inside async context",
    });
  });
});
