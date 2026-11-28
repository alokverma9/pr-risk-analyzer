import { describe, expect, it } from "vitest";
import { createTreeSitterRegistry, getLanguageForFile } from "./tree-sitter.js";

describe("tree-sitter registry", () => {
  it("maps supported extensions to languages", () => {
    expect(getLanguageForFile("src/index.ts")).toBe("typescript");
    expect(getLanguageForFile("src/App.tsx")).toBe("tsx");
    expect(getLanguageForFile("src/util.mjs")).toBe("javascript");
    expect(getLanguageForFile("src/Button.jsx")).toBe("javascript");
    expect(getLanguageForFile("pkg/main.py")).toBe("python");
    expect(getLanguageForFile("README.md")).toBeNull();
  });

  it("loads all four vendored WASM grammars and parses valid and broken syntax", async () => {
    const registry = await createTreeSitterRegistry();

    expect(registry.getAbiVersion("javascript")).toBeGreaterThanOrEqual(14);
    expect(registry.getAbiVersion("typescript")).toBeGreaterThanOrEqual(14);
    expect(registry.getAbiVersion("tsx")).toBeGreaterThanOrEqual(14);
    expect(registry.getAbiVersion("python")).toBeGreaterThanOrEqual(14);

    const jsOk = registry.parse("javascript", 'import x from "./a";', (tree) => ({
      type: tree.rootNode.type,
      hasError: tree.rootNode.hasError,
    }));
    expect(jsOk).toEqual({ type: "program", hasError: false });

    const tsOk = registry.parse("typescript", 'import type { Foo } from "./foo";', (tree) => ({
      type: tree.rootNode.type,
      hasError: tree.rootNode.hasError,
    }));
    expect(tsOk).toEqual({ type: "program", hasError: false });

    const tsxOk = registry.parse(
      "tsx",
      'export const View = () => <div className="x" />;',
      (tree) => ({
        type: tree.rootNode.type,
        hasError: tree.rootNode.hasError,
      }),
    );
    expect(tsxOk).toEqual({ type: "program", hasError: false });

    const pyBroken = registry.parse("python", "import os\ndef broken(:\n", (tree) => ({
      type: tree.rootNode.type,
      hasError: tree.rootNode.hasError,
    }));
    expect(pyBroken.type).toBe("module");
    expect(pyBroken.hasError).toBe(true);
  });
});
