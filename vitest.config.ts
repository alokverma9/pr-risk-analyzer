import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: [
            "packages/**/*.test.ts",
            "apps/api/**/*.test.ts",
            "apps/worker/**/*.test.ts",
            "test/**/*.test.ts",
          ],
          exclude: ["**/*.int.test.ts", "**/node_modules/**", "**/dist/**"],
        },
      },
      {
        test: {
          name: "dashboard",
          environment: "jsdom",
          include: ["apps/dashboard/**/*.test.ts", "apps/dashboard/**/*.test.tsx"],
          exclude: ["**/node_modules/**", "**/dist/**"],
          setupFiles: ["apps/dashboard/src/test/setup.ts"],
        },
      },
      {
        test: {
          name: "integration",
          environment: "node",
          include: ["packages/**/*.int.test.ts", "apps/**/*.int.test.ts", "test/**/*.int.test.ts"],
          exclude: ["**/node_modules/**", "**/dist/**"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "lcov"],
      include: ["packages/*/src/**/*.ts", "apps/*/src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/*.int.test.ts", "**/dist/**", "**/generated/**"],
      thresholds: {
        lines: 80,
        branches: 70,
      },
    },
  },
});
