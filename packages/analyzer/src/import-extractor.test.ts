import { beforeAll, describe, expect, it } from "vitest";
import { extractImports } from "./import-extractor.js";
import { createTreeSitterRegistry, type TreeSitterRegistry } from "./tree-sitter.js";

describe("extractImports", () => {
  let registry: TreeSitterRegistry;

  beforeAll(async () => {
    registry = await createTreeSitterRegistry();
  });

  it("extracts TS/JS static, type-only, re-export, require, and dynamic imports", () => {
    const source = `
      import defaultExport from "./a";
      import type { Foo } from "./types";
      export { bar } from "../bar";
      export * from "./reexport";
      const fs = require("node:fs");
      const local = require("./local-cjs");
      async function load() {
        await import("./lazy");
        await import(\`./dynamic/\${name}\`);
      }
    `;

    const result = extractImports(registry, "typescript", source);
    expect(result.hasSyntaxError).toBe(false);
    expect(result.imports).toEqual([
      { kind: "js", specifier: "./a", isTypeOnly: false, isDynamic: false },
      { kind: "js", specifier: "./types", isTypeOnly: true, isDynamic: false },
      { kind: "js", specifier: "../bar", isTypeOnly: false, isDynamic: false },
      { kind: "js", specifier: "./reexport", isTypeOnly: false, isDynamic: false },
      { kind: "js", specifier: "node:fs", isTypeOnly: false, isDynamic: false },
      { kind: "js", specifier: "./local-cjs", isTypeOnly: false, isDynamic: false },
      { kind: "js", specifier: "./lazy", isTypeOnly: false, isDynamic: true },
    ]);
  });

  it("extracts Python absolute and relative imports", () => {
    const source = `
import os, sys
import pkg.sub as s
from pkg.core import Engine, Runner as R
from . import utils, helpers
from ..shared.models import User
`;

    const result = extractImports(registry, "python", source);
    expect(result.hasSyntaxError).toBe(false);
    expect(result.imports).toEqual([
      { kind: "python", module: "os", relativeLevel: 0, names: [] },
      { kind: "python", module: "sys", relativeLevel: 0, names: [] },
      { kind: "python", module: "pkg.sub", relativeLevel: 0, names: [] },
      { kind: "python", module: "pkg.core", relativeLevel: 0, names: ["Engine", "Runner"] },
      { kind: "python", module: "", relativeLevel: 1, names: ["utils", "helpers"] },
      { kind: "python", module: "shared.models", relativeLevel: 2, names: ["User"] },
    ]);
  });

  it("remains tolerant of syntax errors and flags hasSyntaxError", () => {
    const brokenTs = `
      import { ok } from "./ok";
      export function broken( {
    `;
    const result = extractImports(registry, "typescript", brokenTs);
    expect(result.hasSyntaxError).toBe(true);
    expect(result.imports).toContainEqual({
      kind: "js",
      specifier: "./ok",
      isTypeOnly: false,
      isDynamic: false,
    });
  });
});
