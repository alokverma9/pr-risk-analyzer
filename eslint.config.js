import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import { importX } from "eslint-plugin-import-x";
import { defineConfig } from "eslint/config";
import { configs as tsConfigs } from "typescript-eslint";

const ALL_INTERNAL_PACKAGES = [
  "@pra/shared",
  "@pra/db",
  "@pra/queue",
  "@pra/github",
  "@pra/analyzer",
  "@pra/llm",
];

const INTERNAL_DOMAIN_PACKAGES = [
  "@pra/db",
  "@pra/queue",
  "@pra/github",
  "@pra/analyzer",
  "@pra/llm",
];

export default defineConfig(
  {
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "**/node_modules/**",
      "**/.pnpm-store/**",
      "packages/db/src/generated/**",
      "fixtures/repos/**",
    ],
  },
  js.configs.recommended,
  importX.flatConfigs.recommended,
  importX.flatConfigs.typescript,
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"],
    extends: [...tsConfigs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      "import-x/resolver-next": [
        createTypeScriptImportResolver({
          alwaysTryTypes: true,
        }),
      ],
    },
    rules: {
      "no-console": "error",
      "import-x/no-cycle": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": "allow-with-description",
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-check": false,
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[property.name=/^(?:\\$queryRawUnsafe|\\$executeRawUnsafe)$/]",
          message:
            "String-built SQL ($queryRawUnsafe / $executeRawUnsafe) is forbidden (SECURITY D-01). Use Prisma query methods or tagged-template $queryRaw.",
        },
        {
          selector: "Literal[value=/^(?:\\$queryRawUnsafe|\\$executeRawUnsafe)$/]",
          message:
            "String-built SQL ($queryRawUnsafe / $executeRawUnsafe) is forbidden (SECURITY D-01). Use Prisma query methods or tagged-template $queryRaw.",
        },
      ],
    },
  },
  // Dependency boundaries (docs/ARCHITECTURE.md §2):
  // packages/* must never depend on apps/*
  {
    files: ["packages/**/*.ts", "packages/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/apps/**", "@pra/api*", "@pra/worker*", "@pra/dashboard*"],
              message: "packages/* must never import from apps/*",
            },
          ],
        },
      ],
    },
  },
  // packages/shared has zero internal @pra/* dependencies
  {
    files: ["packages/shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: ALL_INTERNAL_PACKAGES.map((name) => ({
            name,
            message: "packages/shared must not import other internal @pra/* packages",
          })),
          patterns: [{ group: ["**/apps/**"], message: "packages/* must never import apps/*" }],
        },
      ],
    },
  },
  // packages/analyzer is pure: no internal packages and no DB/queue dependencies
  {
    files: ["packages/analyzer/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...ALL_INTERNAL_PACKAGES.map((name) => ({
              name,
              message: "packages/analyzer must have no internal @pra/* dependencies",
            })),
            { name: "prisma", message: "packages/analyzer must not import DB tooling" },
            { name: "@prisma/client", message: "packages/analyzer must not import DB client" },
            { name: "bullmq", message: "packages/analyzer must not import queue tooling" },
            { name: "ioredis", message: "packages/analyzer must not import Redis client" },
          ],
          patterns: [{ group: ["**/apps/**"], message: "packages/* must never import apps/*" }],
        },
      ],
    },
  },
  // Domain packages (llm, github, db, queue) may only import @pra/shared internally
  {
    files: [
      "packages/llm/**/*.ts",
      "packages/github/**/*.ts",
      "packages/db/**/*.ts",
      "packages/queue/**/*.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: INTERNAL_DOMAIN_PACKAGES.map((name) => ({
            name,
            message: "Domain packages may only import @pra/shared internally",
          })),
          patterns: [{ group: ["**/apps/**"], message: "packages/* must never import apps/*" }],
        },
      ],
    },
  },
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    ...tsConfigs.disableTypeChecked,
  },
  eslintConfigPrettier,
);
