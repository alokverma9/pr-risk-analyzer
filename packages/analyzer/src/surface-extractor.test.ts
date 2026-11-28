import { beforeAll, describe, expect, it } from "vitest";
import { extractExportedSurface } from "./surface-extractor.js";
import { createTreeSitterRegistry, type TreeSitterRegistry } from "./tree-sitter.js";

describe("extractExportedSurface", () => {
  let registry: TreeSitterRegistry;

  beforeAll(async () => {
    registry = await createTreeSitterRegistry();
  });

  it("extracts TS named exports, params (optional/default/rest), classes, interfaces, types, and re-exports", () => {
    const source = `
      const privateHelper = (x: number) => x + 1;
      export function greet(name: string, title?: string, ...tags: string[]): string {
        return name;
      }
      export const multiply = (a: number, b = 2): number => a * b;
      export class Service {}
      export interface Config { port: number; }
      export type UserId = string;
      export const VERSION: string = "1.0.0";
      export { privateHelper as publicHelper };
      export { foo, bar as baz } from "./other";
      export * from "./barrel";
      export * as ns from "./namespaced";
      export default function main(arg: boolean): void {}
    `;

    const surface = extractExportedSurface(registry, "typescript", source);
    expect(surface.hasSyntaxError).toBe(false);
    expect(surface.starReexports).toEqual(["./barrel"]);

    const byName = new Map(surface.symbols.map((s) => [s.name, s]));
    expect(byName.get("privateHelper")).toBeUndefined();

    expect(byName.get("greet")).toMatchObject({
      kind: "function",
      returnType: "string",
      params: [
        {
          name: "name",
          isOptional: false,
          isRest: false,
          hasDefault: false,
          typeAnnotation: "string",
        },
        {
          name: "title",
          isOptional: true,
          isRest: false,
          hasDefault: false,
          typeAnnotation: "string",
        },
        {
          name: "tags",
          isOptional: true,
          isRest: true,
          hasDefault: false,
          typeAnnotation: "string[]",
        },
      ],
    });

    expect(byName.get("multiply")).toMatchObject({
      kind: "function",
      returnType: "number",
      params: [
        {
          name: "a",
          isOptional: false,
          isRest: false,
          hasDefault: false,
          typeAnnotation: "number",
        },
        { name: "b", isOptional: true, isRest: false, hasDefault: true },
      ],
    });

    expect(byName.get("Service")).toMatchObject({ kind: "class" });
    expect(byName.get("Config")).toMatchObject({ kind: "interface", isTypeOnly: true });
    expect(byName.get("UserId")).toMatchObject({
      kind: "type",
      typeText: "string",
      isTypeOnly: true,
    });
    expect(byName.get("VERSION")).toMatchObject({ kind: "variable", typeText: "string" });
    expect(byName.get("publicHelper")).toMatchObject({ kind: "function", name: "publicHelper" });
    expect(byName.get("foo")).toMatchObject({ kind: "reexport", reexportSource: "./other" });
    expect(byName.get("baz")).toMatchObject({ kind: "reexport", reexportSource: "./other" });
    expect(byName.get("ns")).toMatchObject({ kind: "reexport", reexportSource: "./namespaced" });
    expect(byName.get("default")).toMatchObject({
      kind: "default",
      returnType: "void",
      params: [
        {
          name: "arg",
          isOptional: false,
          isRest: false,
          hasDefault: false,
          typeAnnotation: "boolean",
        },
      ],
    });
  });

  it("extracts TS function overloads under a single exported symbol", () => {
    const source = `
      export function parse(input: string): number;
      export function parse(input: Buffer, encoding?: string): number;
      export function parse(input: string | Buffer, encoding?: string): number {
        return 0;
      }
    `;

    const surface = extractExportedSurface(registry, "typescript", source);
    expect(surface.hasSyntaxError).toBe(false);
    expect(surface.symbols).toHaveLength(1);
    expect(surface.symbols[0]?.overloads).toHaveLength(3);
  });

  it("extracts Python public defs/classes, respects __all__, and ignores underscore-private without __all__", () => {
    const withoutAll = `
def _internal(x):
    return x

def public_fn(a: int, b: str = "x", *args, **kwargs) -> bool:
    return True

class PublicClass:
    pass

class _PrivateClass:
    pass
`;
    const s1 = extractExportedSurface(registry, "python", withoutAll);
    expect(s1.hasSyntaxError).toBe(false);
    expect(s1.symbols.map((s) => s.name)).toEqual(["public_fn", "PublicClass"]);
    expect(s1.symbols[0]).toMatchObject({
      name: "public_fn",
      kind: "function",
      returnType: "bool",
      params: [
        { name: "a", isOptional: false, isRest: false, hasDefault: false, typeAnnotation: "int" },
        { name: "b", isOptional: true, isRest: false, hasDefault: true, typeAnnotation: "str" },
        { name: "args", isOptional: true, isRest: true, hasDefault: false },
        { name: "kwargs", isOptional: true, isRest: true, hasDefault: false },
      ],
    });

    const withAll = `
__all__ = ["_explicit_export", "reexported_name"]

def _explicit_export(x):
    return x

def unexported_public():
    pass
`;
    const s2 = extractExportedSurface(registry, "python", withAll);
    expect(s2.hasSyntaxError).toBe(false);
    expect(s2.symbols.map((s) => s.name)).toEqual(["_explicit_export", "reexported_name"]);
    expect(s2.symbols[0]?.kind).toBe("function");
    expect(s2.symbols[1]?.kind).toBe("reexport");
  });

  it("is tolerant of syntax errors", () => {
    const surface = extractExportedSurface(registry, "typescript", "export function broken( {");
    expect(surface.hasSyntaxError).toBe(true);
    expect(Array.isArray(surface.symbols)).toBe(true);
  });
});
