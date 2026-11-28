export type Clock = () => Date;

/** Default wall-clock provider for production code; inject fakes in tests. */
export const systemClock: Clock = () => new Date();

/** Returns the current timestamp formatted as ISO 8601 UTC. */
export function nowIso(clock: Clock = systemClock): string {
  return clock().toISOString();
}

/** Computes elapsed milliseconds from a `process.hrtime.bigint()` start reading. */
export function elapsedMs(startNs: bigint, endNs: bigint = process.hrtime.bigint()): number {
  return Number(endNs - startNs) / 1_000_000;
}
