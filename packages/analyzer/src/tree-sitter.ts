import path from "node:path";
import { Language, Parser, type Tree } from "web-tree-sitter";

export type SupportedLanguage = "javascript" | "typescript" | "tsx" | "python";

const EXTENSION_TO_LANGUAGE: Record<string, SupportedLanguage> = {
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".py": "python",
  ".pyi": "python",
};

const GRAMMAR_FILENAMES: Record<SupportedLanguage, string> = {
  javascript: "tree-sitter-javascript.wasm",
  typescript: "tree-sitter-typescript.wasm",
  tsx: "tree-sitter-tsx.wasm",
  python: "tree-sitter-python.wasm",
};

let initPromise: Promise<void> | null = null;

function ensureParserInitialized(): Promise<void> {
  if (initPromise === null) {
    initPromise = Parser.init();
  }
  return initPromise;
}

/**
 * Returns the tree-sitter language for a repo-relative file path, or null if unsupported.
 */
export function getLanguageForFile(filePath: string): SupportedLanguage | null {
  const ext = path.posix.extname(filePath.replaceAll("\\", "/")).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext] ?? null;
}

export interface TreeSitterRegistry {
  parse<T>(language: SupportedLanguage, source: string, fn: (tree: Tree) => T): T;
  getAbiVersion(language: SupportedLanguage): number;
}

/**
 * Loads vendored WASM grammars for javascript, typescript, tsx, and python.
 * Reuses a single Parser instance per call with deterministic tree cleanup to avoid WASM heap growth.
 */
export async function createTreeSitterRegistry(
  grammarsDir = path.resolve(import.meta.dirname, "../grammars"),
): Promise<TreeSitterRegistry> {
  await ensureParserInitialized();

  const languages = new Map<SupportedLanguage, Language>();
  for (const [lang, filename] of Object.entries(GRAMMAR_FILENAMES) as [
    SupportedLanguage,
    string,
  ][]) {
    const wasmPath = path.join(grammarsDir, filename);
    const loaded = await Language.load(wasmPath);
    languages.set(lang, loaded);
  }

  const parser = new Parser();

  return {
    parse<T>(language: SupportedLanguage, source: string, fn: (tree: Tree) => T): T {
      const lang = languages.get(language);
      if (lang === undefined) {
        throw new Error(`Unsupported tree-sitter language: ${language}`);
      }
      parser.setLanguage(lang);
      const tree = parser.parse(source);
      if (tree === null) {
        throw new Error(`Tree-sitter failed to parse ${language} source`);
      }
      try {
        return fn(tree);
      } finally {
        tree.delete();
      }
    },
    getAbiVersion(language: SupportedLanguage): number {
      const lang = languages.get(language);
      if (lang === undefined) {
        throw new Error(`Unsupported tree-sitter language: ${language}`);
      }
      return lang.abiVersion;
    },
  };
}
