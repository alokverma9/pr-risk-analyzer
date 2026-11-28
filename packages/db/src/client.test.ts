import { afterEach, describe, expect, it } from "vitest";
import { ValidationError } from "@pra/shared";
import {
  createDb,
  disconnectSingletonDb,
  fromApiId,
  getDb,
  MAX_PG_BIGINT,
  toApiId,
} from "./client.js";
import { assertNotProduction } from "./seed.js";

describe("BigInt ID helpers", () => {
  it("converts BigInt values to decimal strings", () => {
    expect(toApiId(0n)).toBe("0");
    expect(toApiId(123_456n)).toBe("123456");
    expect(toApiId(9_007_199_254_740_993n)).toBe("9007199254740993");
    expect(toApiId(MAX_PG_BIGINT)).toBe("9223372036854775807");
  });

  it("parses valid decimal ID strings into BigInt", () => {
    expect(fromApiId("0")).toBe(0n);
    expect(fromApiId("9876543210123")).toBe(9_876_543_210_123n);
    expect(fromApiId("9223372036854775807")).toBe(MAX_PG_BIGINT);
  });

  it("rejects malformed or out-of-range API IDs with ValidationError", () => {
    const invalidInputs = [
      "",
      " ",
      "01",
      "-1",
      "123abc",
      "12.34",
      " 123",
      "9223372036854775808",
      "99999999999999999999",
    ];

    for (const input of invalidInputs) {
      expect(() => fromApiId(input)).toThrow(ValidationError);
    }
  });
});

describe("Database client factory and singleton", () => {
  afterEach(async () => {
    await disconnectSingletonDb();
  });

  it("creates isolated handles with idempotent disconnect", async () => {
    const db = createDb({
      DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pr_risk_analyzer",
    });

    await expect(db.disconnect()).resolves.toBeUndefined();
    await expect(db.disconnect()).resolves.toBeUndefined();
  });

  it("returns the same singleton instance from getDb until disconnected", async () => {
    const config = {
      DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/pr_risk_analyzer",
    };

    const first = getDb(config, { maxConnections: 2 });
    const second = getDb(config);
    expect(second).toBe(first);

    await disconnectSingletonDb();
    const third = getDb(config);
    expect(third).not.toBe(first);
  });
});

describe("Seed production guard", () => {
  it("throws when NODE_ENV is production", () => {
    expect(() => {
      assertNotProduction("production");
    }).toThrow(/production/i);
  });

  it("allows development and test environments", () => {
    expect(() => {
      assertNotProduction("development");
    }).not.toThrow();
    expect(() => {
      assertNotProduction("test");
    }).not.toThrow();
    expect(() => {
      assertNotProduction(undefined);
    }).not.toThrow();
  });
});
