import { describe, expect, it } from "vitest";
import {
  buildTsConfigIndex,
  detectPythonRoots,
  resolveImportTargets,
  resolveJsImport,
  resolvePythonImport,
  stripJsonCommentsAndTrailingCommas,
} from "./resolver.js";

describe("TS/JS resolver", () => {
  it("strips JSONC comments and trailing commas safely", () => {
    const jsonc = `{
      // line comment
      "compilerOptions": {
        /* block comment */
        "baseUrl": ".",
        "paths": {
          "@app/*": ["src/*"], // trailing
        },
      },
    }`;
    const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(jsonc)) as {
      compilerOptions: { baseUrl: string; paths: Record<string, string[]> };
    };
    expect(parsed.compilerOptions.baseUrl).toBe(".");
    expect(parsed.compilerOptions.paths["@app/*"]).toEqual(["src/*"]);
  });

  it("resolves relative paths, index files, .js-to-.ts ESM imports, and tsconfig extends/paths", () => {
    const fileSet = new Set([
      "src/index.ts",
      "src/utils/index.ts",
      "src/core/engine.ts",
      "packages/shared/src/types.ts",
    ]);

    const tsConfigs = buildTsConfigIndex([
      {
        configPath: "tsconfig.base.json",
        rawContent: JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: {
              "@shared/*": ["packages/shared/src/*"],
            },
          },
        }),
      },
      {
        configPath: "tsconfig.json",
        rawContent: JSON.stringify({
          extends: "./tsconfig.base.json",
          compilerOptions: {
            paths: {
              "@app/*": ["src/*"],
            },
          },
        }),
      },
    ]);

    expect(
      resolveJsImport(
        "src/index.ts",
        { kind: "js", specifier: "./utils", isTypeOnly: false, isDynamic: false },
        fileSet,
        tsConfigs,
      ),
    ).toBe("src/utils/index.ts");

    expect(
      resolveJsImport(
        "src/index.ts",
        { kind: "js", specifier: "./core/engine.js", isTypeOnly: false, isDynamic: false },
        fileSet,
        tsConfigs,
      ),
    ).toBe("src/core/engine.ts");

    expect(
      resolveJsImport(
        "src/index.ts",
        { kind: "js", specifier: "@app/core/engine", isTypeOnly: false, isDynamic: false },
        fileSet,
        tsConfigs,
      ),
    ).toBe("src/core/engine.ts");

    expect(
      resolveJsImport(
        "src/index.ts",
        { kind: "js", specifier: "@shared/types", isTypeOnly: true, isDynamic: false },
        fileSet,
        tsConfigs,
      ),
    ).toBe("packages/shared/src/types.ts");

    expect(
      resolveJsImport(
        "src/index.ts",
        { kind: "js", specifier: "zod", isTypeOnly: false, isDynamic: false },
        fileSet,
        tsConfigs,
      ),
    ).toBeNull();

    // baseUrl resolution without paths
    const baseOnlyConfigs = buildTsConfigIndex([
      {
        configPath: "tsconfig.json",
        rawContent: JSON.stringify({ compilerOptions: { baseUrl: "src" } }),
      },
    ]);
    expect(
      resolveJsImport(
        "src/index.ts",
        { kind: "js", specifier: "core/engine", isTypeOnly: false, isDynamic: false },
        fileSet,
        baseOnlyConfigs,
      ),
    ).toBe("src/core/engine.ts");
  });
});

describe("Python resolver", () => {
  it("detects package roots and resolves absolute and relative imports", () => {
    const fileSet = new Set([
      "src/mypkg/__init__.py",
      "src/mypkg/core.py",
      "src/mypkg/sub/__init__.py",
      "src/mypkg/sub/worker.py",
      "src/mypkg/utils.py",
    ]);

    const roots = detectPythonRoots(fileSet);
    expect(roots).toContain("src");

    expect(
      resolvePythonImport(
        "src/mypkg/sub/worker.py",
        { kind: "python", module: "mypkg.core", relativeLevel: 0, names: ["run"] },
        fileSet,
        roots,
      ),
    ).toEqual(["src/mypkg/core.py"]);

    expect(
      resolvePythonImport(
        "src/mypkg/sub/worker.py",
        { kind: "python", module: "", relativeLevel: 2, names: ["utils"] },
        fileSet,
        roots,
      ),
    ).toEqual(["src/mypkg/__init__.py", "src/mypkg/utils.py"]);

    expect(
      resolvePythonImport(
        "src/mypkg/sub/worker.py",
        { kind: "python", module: "os", relativeLevel: 0, names: [] },
        fileSet,
        roots,
      ),
    ).toEqual([]);

    expect(
      resolveImportTargets(
        "src/mypkg/sub/worker.py",
        { kind: "python", module: "mypkg.core", relativeLevel: 0, names: [] },
        { fileSet, tsConfigs: [], pythonRoots: roots },
      ),
    ).toEqual(["src/mypkg/core.py"]);

    expect(
      resolveImportTargets(
        "src/mypkg/sub/worker.py",
        { kind: "js", specifier: "./missing", isTypeOnly: false, isDynamic: false },
        { fileSet, tsConfigs: [], pythonRoots: roots },
      ),
    ).toEqual([]);

    // Extends array & cycle protection
    const cyclicConfigs = buildTsConfigIndex([
      {
        configPath: "tsconfig.a.json",
        rawContent: JSON.stringify({ extends: ["./tsconfig.b"] }),
      },
      {
        configPath: "tsconfig.b.json",
        rawContent: JSON.stringify({
          extends: ["./tsconfig.a.json"],
          compilerOptions: { baseUrl: "." },
        }),
      },
    ]);
    expect(cyclicConfigs).toHaveLength(2);

    // Relative python import with module path
    expect(
      resolvePythonImport(
        "src/mypkg/sub/worker.py",
        { kind: "python", module: "core", relativeLevel: 2, names: ["*"] },
        fileSet,
        roots,
      ),
    ).toEqual(["src/mypkg/core.py"]);
  });
});
