import type { Node } from "web-tree-sitter";
import type { SupportedLanguage, TreeSitterRegistry } from "./tree-sitter.js";

export interface JsImport {
  kind: "js";
  specifier: string;
  isTypeOnly: boolean;
  isDynamic: boolean;
}

export interface PythonImport {
  kind: "python";
  module: string;
  relativeLevel: number;
  names: string[];
}

export type ExtractedImport = JsImport | PythonImport;

export interface ExtractImportsResult {
  imports: ExtractedImport[];
  hasSyntaxError: boolean;
}

function unquoteJsString(node: Node): string | null {
  if (node.isMissing) {
    return null;
  }
  if (node.type === "string") {
    const text = node.text;
    if (text.length >= 2) {
      return text.slice(1, -1);
    }
    return null;
  }
  if (node.type === "template_string") {
    // Only accept static template literals without interpolations.
    for (const child of node.namedChildren) {
      if (child.type === "template_substitution") {
        return null;
      }
    }
    const text = node.text;
    if (text.length >= 2) {
      return text.slice(1, -1);
    }
  }
  return null;
}

function getStringArgument(callNode: Node): string | null {
  const argsNode = callNode.childForFieldName("arguments");
  if (argsNode === null) {
    return null;
  }
  const firstArg = argsNode.namedChild(0);
  if (firstArg === null) {
    return null;
  }
  return unquoteJsString(firstArg);
}

function walkNode(node: Node, visit: (n: Node) => void): void {
  visit(node);
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child !== null) {
      walkNode(child, visit);
    }
  }
}

function extractJsImports(root: Node): JsImport[] {
  const imports: JsImport[] = [];

  walkNode(root, (node) => {
    if (node.type === "import_statement") {
      const sourceNode = node.childForFieldName("source");
      if (sourceNode !== null) {
        const specifier = unquoteJsString(sourceNode);
        if (specifier !== null && specifier.length > 0) {
          const isTypeOnly = node.children.some((child) => !child.isNamed && child.text === "type");
          imports.push({ kind: "js", specifier, isTypeOnly, isDynamic: false });
        }
      }
      return;
    }

    if (node.type === "export_statement") {
      const sourceNode = node.childForFieldName("source");
      if (sourceNode !== null) {
        const specifier = unquoteJsString(sourceNode);
        if (specifier !== null && specifier.length > 0) {
          const isTypeOnly = node.children.some((child) => !child.isNamed && child.text === "type");
          imports.push({ kind: "js", specifier, isTypeOnly, isDynamic: false });
        }
      }
      return;
    }

    if (node.type === "call_expression") {
      const fnNode = node.childForFieldName("function");
      if (fnNode === null) {
        return;
      }
      if (fnNode.type === "import") {
        const specifier = getStringArgument(node);
        if (specifier !== null && specifier.length > 0) {
          imports.push({ kind: "js", specifier, isTypeOnly: false, isDynamic: true });
        }
        return;
      }
      if (fnNode.type === "identifier" && fnNode.text === "require") {
        const specifier = getStringArgument(node);
        if (specifier !== null && specifier.length > 0) {
          imports.push({ kind: "js", specifier, isTypeOnly: false, isDynamic: false });
        }
      }
    }
  });

  return imports;
}

function extractPythonImports(root: Node): PythonImport[] {
  const imports: PythonImport[] = [];

  walkNode(root, (node) => {
    if (node.type === "import_statement") {
      for (const child of node.namedChildren) {
        if (child.type === "dotted_name" && !child.isMissing) {
          imports.push({
            kind: "python",
            module: child.text,
            relativeLevel: 0,
            names: [],
          });
        } else if (child.type === "aliased_import") {
          const nameNode = child.childForFieldName("name");
          if (nameNode !== null && nameNode.type === "dotted_name" && !nameNode.isMissing) {
            imports.push({
              kind: "python",
              module: nameNode.text,
              relativeLevel: 0,
              names: [],
            });
          }
        }
      }
      return;
    }

    if (node.type === "import_from_statement") {
      const moduleNameNode = node.childForFieldName("module_name");
      if (moduleNameNode === null || moduleNameNode.isMissing) {
        return;
      }

      let relativeLevel = 0;
      let moduleName = "";

      if (moduleNameNode.type === "dotted_name") {
        moduleName = moduleNameNode.text;
      } else if (moduleNameNode.type === "relative_import") {
        for (const child of moduleNameNode.namedChildren) {
          if (child.type === "import_prefix") {
            relativeLevel = child.text.length;
          } else if (child.type === "dotted_name" && !child.isMissing) {
            moduleName = child.text;
          }
        }
      }

      const names: string[] = [];
      for (const child of node.namedChildren) {
        if (child.id === moduleNameNode.id) {
          continue;
        }
        if (child.type === "dotted_name" && !child.isMissing) {
          names.push(child.text);
        } else if (child.type === "aliased_import") {
          const nameNode = child.childForFieldName("name");
          if (nameNode !== null && !nameNode.isMissing) {
            names.push(nameNode.text);
          }
        }
      }

      if (moduleName.length > 0 || relativeLevel > 0) {
        imports.push({
          kind: "python",
          module: moduleName,
          relativeLevel,
          names,
        });
      }
    }
  });

  return imports;
}

/**
 * Purely extracts import specifiers from source text using tree-sitter.
 * Syntax-error tolerant: never throws on invalid syntax and reports `hasSyntaxError`.
 */
export function extractImports(
  registry: TreeSitterRegistry,
  language: SupportedLanguage,
  source: string,
): ExtractImportsResult {
  return registry.parse(language, source, (tree) => {
    const hasSyntaxError = tree.rootNode.hasError;
    const imports =
      language === "python" ? extractPythonImports(tree.rootNode) : extractJsImports(tree.rootNode);
    return { imports, hasSyntaxError };
  });
}
