import { describe, expect, it } from "vitest";
import { elapsedMs, nowIso, systemClock } from "./time.js";

describe("time helpers", () => {
  it("formats injected clock timestamps in ISO 8601 UTC", () => {
    const fixedDate = new Date("2026-11-28T10:15:30.123Z");
    expect(nowIso(() => fixedDate)).toBe("2026-11-28T10:15:30.123Z");
    expect(systemClock()).toBeInstanceOf(Date);
  });

  it("computes elapsed milliseconds from nanosecond monotonic readings", () => {
    const start = 1_000_000_000n;
    const end = 1_042_500_000n;
    expect(elapsedMs(start, end)).toBe(42.5);
    expect(elapsedMs(process.hrtime.bigint())).toBeGreaterThanOrEqual(0);
  });
});
