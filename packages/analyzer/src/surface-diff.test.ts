import { beforeAll, describe, expect, it } from "vitest";
import { diffExportedSurfaces } from "./surface-diff.js";
import { extractExportedSurface } from "./surface-extractor.js";
import { createTreeSitterRegistry, type TreeSitterRegistry } from "./tree-sitter.js";

describe("diffExportedSurfaces (US-12)", () => {
  let registry: TreeSitterRegistry;

  beforeAll(async () => {
    registry = await createTreeSitterRegistry();
  });

  it("US-12.1: detects removed_export when an exported function, class, type, or barrel star is removed", () => {
    const base = extractExportedSurface(
      registry,
      "typescript",
      `
        export function alpha() {}
        export class Beta {}
        export type Gamma = string;
        export * from "./barrel";
      `,
    );
    const head = extractExportedSurface(
      registry,
      "typescript",
      `
        export class Beta {}
      `,
    );

    const findings = diffExportedSurfaces("src/api.ts", base, head);
    expect(findings.filter((f) => f.kind === "removed_export").map((f) => f.symbol)).toEqual([
      "alpha",
      "Gamma",
      "* from ./barrel",
    ]);
  });

  it("US-12.1b: detects removed_export for every export when a file is deleted", () => {
    const base = extractExportedSurface(
      registry,
      "typescript",
      `
        export function gone() {}
        export default function() {}
      `,
    );

    const findings = diffExportedSurfaces("src/deleted.ts", base, null);
    expect(findings).toHaveLength(2);
    expect(findings.every((f) => f.kind === "removed_export" && f.confidence === "high")).toBe(
      true,
    );
  });

  it("US-12.2: detects signature_change for removed param, added required param, and optional->required", () => {
    const base = extractExportedSurface(
      registry,
      "typescript",
      `
        export function f1(a: string, b: number) {}
        export function f2(a: string) {}
        export function f3(a: string, b?: number) {}
        export function f4(a: string) {}
      `,
    );
    const head = extractExportedSurface(
      registry,
      "typescript",
      `
        export function f1(a: string) {}
        export function f2(a: string, b: number) {}
        export function f3(a: string, b: number) {}
        export function f4(a: string, b?: number) {}
      `,
    );

    const findings = diffExportedSurfaces("src/sigs.ts", base, head);
    expect(findings.map((f) => ({ symbol: f.symbol, kind: f.kind }))).toEqual([
      { symbol: "f1", kind: "signature_change" },
      { symbol: "f2", kind: "signature_change" },
      { symbol: "f3", kind: "signature_change" },
    ]);
    // f4 added an optional parameter, which is backwards-compatible.
    expect(findings.find((f) => f.symbol === "f4")).toBeUndefined();
  });

  it("US-12.3: produces no findings for private (non-exported / Python underscore) changes", () => {
    const baseTs = extractExportedSurface(
      registry,
      "typescript",
      `
        function internalHelper(a: string) { return a; }
        export function publicApi(x: number) { return internalHelper(String(x)); }
      `,
    );
    const headTs = extractExportedSurface(
      registry,
      "typescript",
      `
        function renamedInternal(a: string, b: number) { return a + String(b); }
        export function publicApi(x: number) { return renamedInternal(String(x), 1); }
      `,
    );
    expect(diffExportedSurfaces("src/priv.ts", baseTs, headTs)).toEqual([]);

    const basePy = extractExportedSurface(
      registry,
      "python",
      `
def _private_fn(x):
    return x

def public_fn(a: int) -> int:
    return _private_fn(a)
`,
    );
    const headPy = extractExportedSurface(
      registry,
      "python",
      `
def _private_fn(x, y):
    return x + y

def public_fn(a: int) -> int:
    return _private_fn(a, 1)
`,
    );
    expect(diffExportedSurfaces("pkg/mod.py", basePy, headPy)).toEqual([]);
  });

  it("handles TS function overloads: removing an overload is breaking, adding one is safe", () => {
    const base = extractExportedSurface(
      registry,
      "typescript",
      `
        export function parse(x: string): number;
        export function parse(x: Buffer): number;
        export function parse(x: string | Buffer): number { return 0; }
      `,
    );
    const headNarrowed = extractExportedSurface(
      registry,
      "typescript",
      `
        export function parse(x: string, encoding: string): number;
        export function parse(x: string, encoding: string): number { return 0; }
      `,
    );
    const headWidened = extractExportedSurface(
      registry,
      "typescript",
      `
        export function parse(x: string): number;
        export function parse(x: Buffer): number;
        export function parse(x: Uint8Array): number;
        export function parse(x: string | Buffer | Uint8Array): number { return 0; }
      `,
    );

    expect(diffExportedSurfaces("src/ov.ts", base, headNarrowed)).toMatchObject([
      { kind: "signature_change", symbol: "parse" },
    ]);
    expect(diffExportedSurfaces("src/ov.ts", base, headWidened)).toEqual([]);
  });

  it("detects renamed_export with low confidence and type_changed as unverified", () => {
    const base = extractExportedSurface(
      registry,
      "typescript",
      `
        export function fetchUserById(id: string): string { return id; }
        export function getCount(x: number): number { return x; }
      `,
    );
    const head = extractExportedSurface(
      registry,
      "typescript",
      `
        export function fetchUserByUuid(id: string): string { return id; }
        export function getCount(x: number): string { return String(x); }
      `,
    );

    const findings = diffExportedSurfaces("src/rename.ts", base, head);
    expect(findings).toContainEqual(
      expect.objectContaining({
        kind: "renamed_export",
        symbol: "fetchUserById",
        newSymbol: "fetchUserByUuid",
        confidence: "low",
        unverified: false,
      }),
    );
    expect(findings).toContainEqual(
      expect.objectContaining({
        kind: "type_changed",
        symbol: "getCount",
        confidence: "low",
        unverified: true,
      }),
    );
  });

  it("detects Python __all__ removals and default parameter changes", () => {
    const base = extractExportedSurface(
      registry,
      "python",
      `
__all__ = ["compute", "Helper"]

def compute(a, b=1):
    return a + b

class Helper:
    pass
`,
    );
    const head = extractExportedSurface(
      registry,
      "python",
      `
__all__ = ["compute"]

def compute(a, b):
    return a + b

class Helper:
    pass
`,
    );

    const findings = diffExportedSurfaces("pkg/calc.py", base, head);
    expect(findings.map((f) => ({ kind: f.kind, symbol: f.symbol }))).toEqual([
      { kind: "removed_export", symbol: "Helper" },
      { kind: "signature_change", symbol: "compute" },
    ]);
  });
});
