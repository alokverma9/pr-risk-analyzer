/** @type {import("@commitlint/types").UserConfig} */
const config = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "header-max-length": [2, "always", 72],
    "type-enum": [
      2,
      "always",
      ["feat", "fix", "docs", "test", "refactor", "perf", "build", "ci", "chore"],
    ],
    "scope-enum": [
      2,
      "always",
      [
        "api",
        "worker",
        "db",
        "github",
        "analyzer",
        "llm",
        "queue",
        "shared",
        "dashboard",
        "infra",
        "docs",
        "deps",
        "security",
      ],
    ],
    "scope-empty": [0],
    "subject-full-stop": [2, "never", "."],
  },
};

export default config;
