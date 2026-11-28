import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildModuleGraphFromDirectory,
  computeDownstreamImpact,
  createTreeSitterRegistry,
  isTestFile,
  type TreeSitterRegistry,
} from "./index.js";

const REPO_FIXTURES_DIR = path.resolve(import.meta.dirname, "../../../fixtures/repos");

describe("module graph & downstream impact (golden fixtures)", () => {
  let registry: TreeSitterRegistry;

  beforeAll(async () => {
    registry = await createTreeSitterRegistry();
  });

  it("builds exact golden graph and impact set for ts-sample (with cycle and tsconfig alias)", async () => {
    const graph = await buildModuleGraphFromDirectory(path.join(REPO_FIXTURES_DIR, "ts-sample"), {
      registry,
    });

    expect(graph.nodes).toEqual([
      "src/app.ts",
      "src/core/cycle-a.ts",
      "src/core/cycle-b.ts",
      "src/core/math.ts",
      "src/service.test.ts",
      "src/service.ts",
    ]);
    expect(graph.syntaxErrorFiles).toEqual([]);
    expect(graph.truncatedByCap).toBe(false);

    expect(Object.fromEntries(graph.forward)).toEqual({
      "src/app.ts": ["src/service.ts"],
      "src/core/cycle-a.ts": ["src/core/cycle-b.ts", "src/core/math.ts"],
      "src/core/cycle-b.ts": ["src/core/cycle-a.ts"],
      "src/core/math.ts": [],
      "src/service.test.ts": ["src/service.ts"],
      "src/service.ts": ["src/core/cycle-a.ts", "src/core/math.ts"],
    });

    const impact = computeDownstreamImpact(graph, ["src/core/math.ts"], {
      maxDepth: 3,
      maxNodes: 200,
    });

    expect(impact.truncated).toBe(false);
    expect(impact.findings).toEqual([
      {
        changedFile: "src/core/math.ts",
        impactedFile: "src/core/cycle-a.ts",
        depth: 1,
        isTest: false,
      },
      {
        changedFile: "src/core/math.ts",
        impactedFile: "src/service.ts",
        depth: 1,
        isTest: false,
      },
      {
        changedFile: "src/core/math.ts",
        impactedFile: "src/core/cycle-b.ts",
        depth: 2,
        isTest: false,
      },
      {
        changedFile: "src/core/math.ts",
        impactedFile: "src/app.ts",
        depth: 2,
        isTest: false,
      },
      {
        changedFile: "src/core/math.ts",
        impactedFile: "src/service.test.ts",
        depth: 2,
        isTest: true,
      },
    ]);

    const truncatedImpact = computeDownstreamImpact(graph, ["src/core/math.ts"], {
      maxDepth: 3,
      maxNodes: 2,
    });
    expect(truncatedImpact.truncated).toBe(true);
    expect(truncatedImpact.findings).toHaveLength(2);
  });

  it("builds exact golden graph and impact set for py-sample", async () => {
    const graph = await buildModuleGraphFromDirectory(path.join(REPO_FIXTURES_DIR, "py-sample"), {
      registry,
    });

    expect(graph.nodes).toEqual([
      "src/mypkg/__init__.py",
      "src/mypkg/models.py",
      "src/mypkg/service.py",
      "src/mypkg/utils.py",
      "tests/test_service.py",
    ]);

    expect(Object.fromEntries(graph.forward)).toEqual({
      "src/mypkg/__init__.py": [],
      "src/mypkg/models.py": [],
      "src/mypkg/service.py": [
        "src/mypkg/__init__.py",
        "src/mypkg/models.py",
        "src/mypkg/utils.py",
      ],
      "src/mypkg/utils.py": ["src/mypkg/models.py"],
      "tests/test_service.py": ["src/mypkg/service.py"],
    });

    const impact = computeDownstreamImpact(graph, ["src/mypkg/models.py"], {
      maxDepth: 3,
      maxNodes: 200,
    });

    expect(impact.truncated).toBe(false);
    expect(impact.findings).toEqual([
      {
        changedFile: "src/mypkg/models.py",
        impactedFile: "src/mypkg/service.py",
        depth: 1,
        isTest: false,
      },
      {
        changedFile: "src/mypkg/models.py",
        impactedFile: "src/mypkg/utils.py",
        depth: 1,
        isTest: false,
      },
      {
        changedFile: "src/mypkg/models.py",
        impactedFile: "tests/test_service.py",
        depth: 2,
        isTest: true,
      },
    ]);
  });

  it("builds exact golden graph for mixed TS/TSX/Python repo", async () => {
    const graph = await buildModuleGraphFromDirectory(path.join(REPO_FIXTURES_DIR, "mixed"), {
      registry,
    });

    expect(Object.fromEntries(graph.forward)).toEqual({
      "backend/app/__init__.py": [],
      "backend/app/db.py": [],
      "backend/app/routes.py": ["backend/app/db.py"],
      "backend/tests/routes_test.py": ["backend/app/routes.py"],
      "frontend/__tests__/api.test.tsx": ["frontend/api.ts"],
      "frontend/api.ts": ["frontend/types.ts"],
      "frontend/types.ts": [],
    });

    const impact = computeDownstreamImpact(graph, ["frontend/types.ts", "backend/app/db.py"]);
    expect(impact.findings).toEqual([
      {
        changedFile: "backend/app/db.py",
        impactedFile: "backend/app/routes.py",
        depth: 1,
        isTest: false,
      },
      {
        changedFile: "backend/app/db.py",
        impactedFile: "backend/tests/routes_test.py",
        depth: 2,
        isTest: true,
      },
      {
        changedFile: "frontend/types.ts",
        impactedFile: "frontend/api.ts",
        depth: 1,
        isTest: false,
      },
      {
        changedFile: "frontend/types.ts",
        impactedFile: "frontend/__tests__/api.test.tsx",
        depth: 2,
        isTest: true,
      },
    ]);
  });

  it("classifies test file patterns accurately", () => {
    expect(isTestFile("src/app.test.ts")).toBe(true);
    expect(isTestFile("src/app.spec.tsx")).toBe(true);
    expect(isTestFile("src/__tests__/helper.ts")).toBe(true);
    expect(isTestFile("tests/test_auth.py")).toBe(true);
    expect(isTestFile("pkg/auth_test.py")).toBe(true);
    expect(isTestFile("src/app.ts")).toBe(false);
  });

  it("skips syntax-error files with warning, skips huge files, and enforces file/time caps", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "pra-graph-test-"));
    try {
      await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
      await fs.writeFile(path.join(tempDir, "src/ok.ts"), "export const x = 1;\n", "utf8");
      await fs.writeFile(
        path.join(tempDir, "src/caller.ts"),
        'import { x } from "./ok";\nexport const y = x;\n',
        "utf8",
      );
      await fs.writeFile(path.join(tempDir, "src/broken.ts"), "export function bad( {\n", "utf8");
      await fs.writeFile(
        path.join(tempDir, "src/huge.ts"),
        `export const s = "${"a".repeat(500)}";\n`,
        "utf8",
      );

      const warned: string[] = [];
      const graph = await buildModuleGraphFromDirectory(tempDir, {
        registry,
        maxFileBytes: 200,
        onSyntaxError: (file) => warned.push(file),
      });

      expect(warned).toEqual(["src/broken.ts"]);
      expect(graph.syntaxErrorFiles).toEqual(["src/broken.ts"]);
      expect(graph.skippedOversizeFiles).toEqual(["src/huge.ts"]);
      expect(graph.reverse.get("src/ok.ts")).toEqual(["src/caller.ts"]);

      const maxFilesGraph = await buildModuleGraphFromDirectory(tempDir, {
        registry,
        maxFiles: 2,
      });
      expect(maxFilesGraph.truncatedByCap).toBe(true);
      expect(maxFilesGraph.truncationReason).toBe("max_files");

      let tick = 0;
      const timeCapGraph = await buildModuleGraphFromDirectory(tempDir, {
        registry,
        timeBudgetMs: 10,
        nowMs: () => {
          tick += 15;
          return tick;
        },
      });
      expect(timeCapGraph.truncatedByCap).toBe(true);
      expect(timeCapGraph.truncationReason).toBe("time_budget");
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
