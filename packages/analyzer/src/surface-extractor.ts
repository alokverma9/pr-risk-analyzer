import type { Node } from "web-tree-sitter";
import type { SupportedLanguage, TreeSitterRegistry } from "./tree-sitter.js";

export type ExportedSymbolKind =
  "function" | "class" | "interface" | "type" | "variable" | "reexport" | "default";

export interface SurfaceParam {
  name: string;
  isOptional: boolean;
  isRest: boolean;
  hasDefault: boolean;
  typeAnnotation?: string | undefined;
}

export interface FunctionOverload {
  params: SurfaceParam[];
  returnType?: string | undefined;
}

export interface ExportedSymbol {
  name: string;
  kind: ExportedSymbolKind;
  params?: SurfaceParam[] | undefined;
  overloads?: FunctionOverload[] | undefined;
  returnType?: string | undefined;
  typeText?: string | undefined;
  reexportSource?: string | undefined;
  isTypeOnly?: boolean | undefined;
}

export interface ExportedSurface {
  symbols: ExportedSymbol[];
  starReexports: string[];
  hasSyntaxError: boolean;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function unquoteString(node: Node): string | null {
  if (node.isMissing) {
    return null;
  }
  const text = node.text;
  if (node.type === "string") {
    // Handle Python quotes (', ", ''', """) and JS quotes (', ")
    if (
      (text.startsWith('"""') && text.endsWith('"""') && text.length >= 6) ||
      (text.startsWith("'''") && text.endsWith("'''") && text.length >= 6)
    ) {
      return text.slice(3, -3);
    }
    if (text.length >= 2) {
      return text.slice(1, -1);
    }
  }
  if (node.type === "string_content") {
    return text;
  }
  return null;
}

function stripLeadingTypeColon(typeNode: Node | null): string | undefined {
  if (typeNode === null || typeNode.isMissing) {
    return undefined;
  }
  const normalized = normalizeText(typeNode.text);
  return normalized.startsWith(":") ? normalized.slice(1).trim() : normalized;
}

function extractJsParams(paramsNode: Node | null): SurfaceParam[] {
  if (paramsNode === null) {
    return [];
  }

  const params: SurfaceParam[] = [];
  for (const child of paramsNode.namedChildren) {
    if (child.isMissing) {
      continue;
    }

    if (child.type === "identifier") {
      params.push({ name: child.text, isOptional: false, isRest: false, hasDefault: false });
      continue;
    }

    if (child.type === "assignment_pattern") {
      const left = child.childForFieldName("left");
      params.push({
        name: left !== null ? normalizeText(left.text) : "param",
        isOptional: true,
        isRest: false,
        hasDefault: true,
      });
      continue;
    }

    if (child.type === "rest_pattern") {
      const arg = child.namedChild(0);
      params.push({
        name: arg !== null ? normalizeText(arg.text) : "rest",
        isOptional: true,
        isRest: true,
        hasDefault: false,
      });
      continue;
    }

    if (child.type === "required_parameter" || child.type === "optional_parameter") {
      const pattern = child.childForFieldName("pattern");
      const value = child.childForFieldName("value");
      const typeNode = child.childForFieldName("type");
      const isRest = pattern?.type === "rest_pattern";
      const hasDefault = value !== null;
      const isOptional = child.type === "optional_parameter" || hasDefault || isRest;

      let paramName = "param";
      if (pattern !== null) {
        if (pattern.type === "rest_pattern") {
          const inner = pattern.namedChild(0);
          paramName = inner !== null ? normalizeText(inner.text) : "rest";
        } else {
          paramName = normalizeText(pattern.text);
        }
      }

      const typeAnnotation = stripLeadingTypeColon(typeNode);
      params.push({
        name: paramName,
        isOptional,
        isRest,
        hasDefault,
        ...(typeAnnotation !== undefined ? { typeAnnotation } : {}),
      });
      continue;
    }

    if (child.type === "rest_parameter") {
      const pattern = child.childForFieldName("pattern") ?? child.namedChild(0);
      const typeNode = child.childForFieldName("type");
      const typeAnnotation = stripLeadingTypeColon(typeNode);
      params.push({
        name: pattern !== null ? normalizeText(pattern.text) : "rest",
        isOptional: true,
        isRest: true,
        hasDefault: false,
        ...(typeAnnotation !== undefined ? { typeAnnotation } : {}),
      });
      continue;
    }

    if (child.type === "object_pattern" || child.type === "array_pattern") {
      params.push({
        name: normalizeText(child.text),
        isOptional: false,
        isRest: false,
        hasDefault: false,
      });
    }
  }

  return params;
}

function extractJsFunctionLike(
  node: Node,
  name: string,
  kind: "function" | "default",
): ExportedSymbol {
  const paramsNode = node.childForFieldName("parameters") ?? node.childForFieldName("parameter");
  let params: SurfaceParam[];
  if (paramsNode !== null && paramsNode.type === "identifier") {
    params = [{ name: paramsNode.text, isOptional: false, isRest: false, hasDefault: false }];
  } else {
    params = extractJsParams(paramsNode);
  }
  const returnType = stripLeadingTypeColon(node.childForFieldName("return_type"));
  return {
    name,
    kind,
    params,
    ...(returnType !== undefined ? { returnType } : {}),
  };
}

function collectLocalJsDeclarations(root: Node): Map<string, ExportedSymbol> {
  const locals = new Map<string, ExportedSymbol>();

  for (const child of root.namedChildren) {
    if (child.type === "function_declaration" || child.type === "function_signature") {
      const nameNode = child.childForFieldName("name");
      if (nameNode !== null && !nameNode.isMissing) {
        locals.set(nameNode.text, extractJsFunctionLike(child, nameNode.text, "function"));
      }
      continue;
    }

    if (child.type === "class_declaration") {
      const nameNode = child.childForFieldName("name");
      if (nameNode !== null && !nameNode.isMissing) {
        locals.set(nameNode.text, { name: nameNode.text, kind: "class" });
      }
      continue;
    }

    if (child.type === "interface_declaration") {
      const nameNode = child.childForFieldName("name");
      const bodyNode = child.childForFieldName("body");
      if (nameNode !== null && !nameNode.isMissing) {
        locals.set(nameNode.text, {
          name: nameNode.text,
          kind: "interface",
          ...(bodyNode !== null ? { typeText: normalizeText(bodyNode.text) } : {}),
        });
      }
      continue;
    }

    if (child.type === "type_alias_declaration") {
      const nameNode = child.childForFieldName("name");
      const valueNode = child.childForFieldName("value");
      if (nameNode !== null && !nameNode.isMissing) {
        locals.set(nameNode.text, {
          name: nameNode.text,
          kind: "type",
          ...(valueNode !== null ? { typeText: normalizeText(valueNode.text) } : {}),
        });
      }
      continue;
    }

    if (child.type === "enum_declaration") {
      const nameNode = child.childForFieldName("name");
      const bodyNode = child.childForFieldName("body");
      if (nameNode !== null && !nameNode.isMissing) {
        locals.set(nameNode.text, {
          name: nameNode.text,
          kind: "type",
          ...(bodyNode !== null ? { typeText: normalizeText(bodyNode.text) } : {}),
        });
      }
      continue;
    }

    if (child.type === "lexical_declaration" || child.type === "variable_declaration") {
      for (const decl of child.namedChildren) {
        if (decl.type !== "variable_declarator") {
          continue;
        }
        const nameNode = decl.childForFieldName("name");
        if (nameNode === null || nameNode.type !== "identifier" || nameNode.isMissing) {
          continue;
        }
        const valueNode = decl.childForFieldName("value");
        const typeText = stripLeadingTypeColon(decl.childForFieldName("type"));
        if (
          valueNode !== null &&
          (valueNode.type === "arrow_function" || valueNode.type === "function_expression")
        ) {
          locals.set(nameNode.text, extractJsFunctionLike(valueNode, nameNode.text, "function"));
        } else {
          locals.set(nameNode.text, {
            name: nameNode.text,
            kind: "variable",
            ...(typeText !== undefined ? { typeText } : {}),
          });
        }
      }
    }
  }

  return locals;
}

function addOrMergeSymbol(map: Map<string, ExportedSymbol>, symbol: ExportedSymbol): void {
  const existing = map.get(symbol.name);
  if (existing === undefined) {
    if (symbol.kind === "function" && symbol.params !== undefined) {
      map.set(symbol.name, {
        ...symbol,
        overloads: [
          {
            params: symbol.params,
            ...(symbol.returnType !== undefined ? { returnType: symbol.returnType } : {}),
          },
        ],
      });
    } else {
      map.set(symbol.name, symbol);
    }
    return;
  }

  // Merge TypeScript function overloads + implementation under the same exported name.
  if (existing.kind === "function" && symbol.kind === "function" && symbol.params !== undefined) {
    const overloads = existing.overloads ?? [];
    overloads.push({
      params: symbol.params,
      ...(symbol.returnType !== undefined ? { returnType: symbol.returnType } : {}),
    });
    map.set(symbol.name, {
      ...existing,
      params: symbol.params,
      overloads,
      ...(symbol.returnType !== undefined ? { returnType: symbol.returnType } : {}),
    });
    return;
  }

  map.set(symbol.name, symbol);
}

function extractJsSurface(root: Node): { symbols: ExportedSymbol[]; starReexports: string[] } {
  const locals = collectLocalJsDeclarations(root);
  const symbolMap = new Map<string, ExportedSymbol>();
  const starReexports = new Set<string>();

  for (const node of root.namedChildren) {
    if (node.type !== "export_statement") {
      continue;
    }

    const isDefault = node.children.some((child) => !child.isNamed && child.text === "default");
    const isStatementTypeOnly = node.children.some(
      (child) => !child.isNamed && child.text === "type",
    );
    const sourceNode = node.childForFieldName("source");
    const reexportSource =
      sourceNode !== null ? (unquoteString(sourceNode) ?? undefined) : undefined;

    if (isDefault) {
      const valueNode =
        node.childForFieldName("value") ??
        node.childForFieldName("declaration") ??
        node.namedChildren.find((c) => c.type !== "decorator");
      if (
        valueNode !== undefined &&
        (valueNode.type === "function_declaration" ||
          valueNode.type === "function_expression" ||
          valueNode.type === "arrow_function")
      ) {
        addOrMergeSymbol(symbolMap, extractJsFunctionLike(valueNode, "default", "default"));
      } else if (valueNode !== undefined && valueNode.type === "identifier") {
        const local = locals.get(valueNode.text);
        if (local !== undefined) {
          addOrMergeSymbol(symbolMap, { ...local, name: "default", kind: "default" });
        } else {
          addOrMergeSymbol(symbolMap, { name: "default", kind: "default" });
        }
      } else {
        addOrMergeSymbol(symbolMap, { name: "default", kind: "default" });
      }
      continue;
    }

    // `export * from "./mod"`
    const hasStarToken = node.children.some((child) => !child.isNamed && child.text === "*");
    const namespaceExport = node.namedChildren.find((c) => c.type === "namespace_export");
    if (namespaceExport !== undefined) {
      const nsIdent = namespaceExport.namedChildren.find((c) => c.type === "identifier");
      if (nsIdent !== undefined && !nsIdent.isMissing) {
        addOrMergeSymbol(symbolMap, {
          name: nsIdent.text,
          kind: "reexport",
          ...(reexportSource !== undefined ? { reexportSource } : {}),
        });
      }
      continue;
    }

    if (hasStarToken && reexportSource !== undefined) {
      starReexports.add(reexportSource);
      continue;
    }

    // `export { a, b as c }` or `export { a } from "./mod"`
    const exportClause = node.namedChildren.find((c) => c.type === "export_clause");
    if (exportClause !== undefined) {
      for (const spec of exportClause.namedChildren) {
        if (spec.type !== "export_specifier") {
          continue;
        }
        const nameNode = spec.childForFieldName("name");
        const aliasNode = spec.childForFieldName("alias");
        const localName = nameNode?.text;
        const exportedName = aliasNode?.text ?? localName;
        if (exportedName === undefined || exportedName.length === 0) {
          continue;
        }
        const isSpecTypeOnly =
          isStatementTypeOnly ||
          spec.children.some((child) => !child.isNamed && child.text === "type");

        if (reexportSource !== undefined) {
          addOrMergeSymbol(symbolMap, {
            name: exportedName,
            kind: "reexport",
            reexportSource,
            ...(isSpecTypeOnly ? { isTypeOnly: true } : {}),
          });
        } else if (localName !== undefined) {
          const local = locals.get(localName);
          if (local !== undefined) {
            addOrMergeSymbol(symbolMap, {
              ...local,
              name: exportedName,
              ...(isSpecTypeOnly ? { isTypeOnly: true } : {}),
            });
          } else {
            addOrMergeSymbol(symbolMap, {
              name: exportedName,
              kind: isSpecTypeOnly ? "type" : "reexport",
              ...(isSpecTypeOnly ? { isTypeOnly: true } : {}),
            });
          }
        }
      }
      continue;
    }

    const declaration = node.childForFieldName("declaration");
    if (declaration === null) {
      continue;
    }

    if (declaration.type === "function_declaration" || declaration.type === "function_signature") {
      const nameNode = declaration.childForFieldName("name");
      if (nameNode !== null && !nameNode.isMissing) {
        addOrMergeSymbol(symbolMap, extractJsFunctionLike(declaration, nameNode.text, "function"));
      }
      continue;
    }

    if (declaration.type === "class_declaration") {
      const nameNode = declaration.childForFieldName("name");
      if (nameNode !== null && !nameNode.isMissing) {
        addOrMergeSymbol(symbolMap, { name: nameNode.text, kind: "class" });
      }
      continue;
    }

    if (declaration.type === "interface_declaration") {
      const nameNode = declaration.childForFieldName("name");
      const bodyNode = declaration.childForFieldName("body");
      if (nameNode !== null && !nameNode.isMissing) {
        addOrMergeSymbol(symbolMap, {
          name: nameNode.text,
          kind: "interface",
          isTypeOnly: true,
          ...(bodyNode !== null ? { typeText: normalizeText(bodyNode.text) } : {}),
        });
      }
      continue;
    }

    if (declaration.type === "type_alias_declaration") {
      const nameNode = declaration.childForFieldName("name");
      const valueNode = declaration.childForFieldName("value");
      if (nameNode !== null && !nameNode.isMissing) {
        addOrMergeSymbol(symbolMap, {
          name: nameNode.text,
          kind: "type",
          isTypeOnly: true,
          ...(valueNode !== null ? { typeText: normalizeText(valueNode.text) } : {}),
        });
      }
      continue;
    }

    if (declaration.type === "enum_declaration") {
      const nameNode = declaration.childForFieldName("name");
      const bodyNode = declaration.childForFieldName("body");
      if (nameNode !== null && !nameNode.isMissing) {
        addOrMergeSymbol(symbolMap, {
          name: nameNode.text,
          kind: "type",
          ...(bodyNode !== null ? { typeText: normalizeText(bodyNode.text) } : {}),
        });
      }
      continue;
    }

    if (declaration.type === "lexical_declaration" || declaration.type === "variable_declaration") {
      for (const decl of declaration.namedChildren) {
        if (decl.type !== "variable_declarator") {
          continue;
        }
        const nameNode = decl.childForFieldName("name");
        if (nameNode === null || nameNode.type !== "identifier" || nameNode.isMissing) {
          continue;
        }
        const valueNode = decl.childForFieldName("value");
        const typeText = stripLeadingTypeColon(decl.childForFieldName("type"));
        if (
          valueNode !== null &&
          (valueNode.type === "arrow_function" || valueNode.type === "function_expression")
        ) {
          addOrMergeSymbol(symbolMap, extractJsFunctionLike(valueNode, nameNode.text, "function"));
        } else {
          addOrMergeSymbol(symbolMap, {
            name: nameNode.text,
            kind: "variable",
            ...(typeText !== undefined ? { typeText } : {}),
          });
        }
      }
    }
  }

  return {
    symbols: [...symbolMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    starReexports: [...starReexports].sort((a, b) => a.localeCompare(b)),
  };
}

function extractPythonParams(paramsNode: Node | null): SurfaceParam[] {
  if (paramsNode === null) {
    return [];
  }

  const params: SurfaceParam[] = [];
  for (const child of paramsNode.namedChildren) {
    if (child.isMissing) {
      continue;
    }

    if (child.type === "positional_separator" || child.type === "keyword_separator") {
      continue;
    }

    if (child.type === "identifier") {
      params.push({ name: child.text, isOptional: false, isRest: false, hasDefault: false });
      continue;
    }

    if (child.type === "default_parameter") {
      const nameNode = child.childForFieldName("name");
      params.push({
        name: nameNode !== null ? nameNode.text : "param",
        isOptional: true,
        isRest: false,
        hasDefault: true,
      });
      continue;
    }

    if (child.type === "typed_parameter") {
      const splat = child.namedChildren.find(
        (c) => c.type === "list_splat_pattern" || c.type === "dictionary_splat_pattern",
      );
      const ident = child.namedChildren.find((c) => c.type === "identifier");
      const typeNode = child.childForFieldName("type");
      const typeAnnotation =
        typeNode !== null && !typeNode.isMissing ? normalizeText(typeNode.text) : undefined;
      if (splat !== undefined) {
        const inner = splat.namedChild(0);
        params.push({
          name: inner !== null ? inner.text : "args",
          isOptional: true,
          isRest: true,
          hasDefault: false,
          ...(typeAnnotation !== undefined ? { typeAnnotation } : {}),
        });
      } else {
        params.push({
          name: ident !== undefined ? ident.text : "param",
          isOptional: false,
          isRest: false,
          hasDefault: false,
          ...(typeAnnotation !== undefined ? { typeAnnotation } : {}),
        });
      }
      continue;
    }

    if (child.type === "typed_default_parameter") {
      const nameNode = child.childForFieldName("name");
      const typeNode = child.childForFieldName("type");
      const typeAnnotation =
        typeNode !== null && !typeNode.isMissing ? normalizeText(typeNode.text) : undefined;
      params.push({
        name: nameNode !== null ? nameNode.text : "param",
        isOptional: true,
        isRest: false,
        hasDefault: true,
        ...(typeAnnotation !== undefined ? { typeAnnotation } : {}),
      });
      continue;
    }

    if (child.type === "list_splat_pattern" || child.type === "dictionary_splat_pattern") {
      const inner = child.namedChild(0);
      params.push({
        name: inner !== null ? inner.text : "args",
        isOptional: true,
        isRest: true,
        hasDefault: false,
      });
    }
  }

  return params;
}

function extractPythonStringList(node: Node | null): string[] | null {
  if (node === null || (node.type !== "list" && node.type !== "tuple" && node.type !== "set")) {
    return null;
  }

  const names: string[] = [];
  for (const child of node.namedChildren) {
    if (child.type === "string") {
      const val = unquoteString(child);
      if (val !== null && val.length > 0) {
        names.push(val);
      }
    }
  }
  return names;
}

function extractPythonSurface(root: Node): { symbols: ExportedSymbol[]; starReexports: string[] } {
  const definitions = new Map<string, ExportedSymbol>();
  let allList: string[] | null = null;

  for (const node of root.namedChildren) {
    let target = node;
    if (node.type === "decorated_definition") {
      const inner = node.childForFieldName("definition");
      if (inner === null) {
        continue;
      }
      target = inner;
    }

    if (target.type === "function_definition") {
      const nameNode = target.childForFieldName("name");
      if (nameNode === null || nameNode.isMissing) {
        continue;
      }
      const params = extractPythonParams(target.childForFieldName("parameters"));
      const returnNode = target.childForFieldName("return_type");
      const returnType =
        returnNode !== null && !returnNode.isMissing ? normalizeText(returnNode.text) : undefined;
      definitions.set(nameNode.text, {
        name: nameNode.text,
        kind: "function",
        params,
        ...(returnType !== undefined ? { returnType } : {}),
      });
      continue;
    }

    if (target.type === "class_definition") {
      const nameNode = target.childForFieldName("name");
      if (nameNode !== null && !nameNode.isMissing) {
        definitions.set(nameNode.text, { name: nameNode.text, kind: "class" });
      }
      continue;
    }

    if (node.type === "expression_statement") {
      const assign = node.namedChild(0);
      if (assign === null || assign.type !== "assignment") {
        continue;
      }
      const left = assign.childForFieldName("left");
      const right = assign.childForFieldName("right");
      if (left === null || left.type !== "identifier" || left.isMissing) {
        continue;
      }

      if (left.text === "__all__") {
        const parsedAll = extractPythonStringList(right);
        if (parsedAll !== null) {
          allList = parsedAll;
        }
        continue;
      }

      const typeNode = assign.childForFieldName("type");
      const typeText =
        typeNode !== null && !typeNode.isMissing ? normalizeText(typeNode.text) : undefined;
      definitions.set(left.text, {
        name: left.text,
        kind: "variable",
        ...(typeText !== undefined ? { typeText } : {}),
      });
    }
  }

  const symbols: ExportedSymbol[] = [];
  if (allList !== null) {
    const seen = new Set<string>();
    for (const exportedName of allList) {
      if (seen.has(exportedName)) {
        continue;
      }
      seen.add(exportedName);
      const def = definitions.get(exportedName);
      if (def !== undefined) {
        symbols.push(def);
      } else {
        symbols.push({ name: exportedName, kind: "reexport" });
      }
    }
  } else {
    for (const [name, sym] of definitions.entries()) {
      if (!name.startsWith("_")) {
        symbols.push(sym);
      }
    }
  }

  symbols.sort((a, b) => a.name.localeCompare(b.name));
  return { symbols, starReexports: [] };
}

/**
 * Purely extracts the exported/public API surface from TS/JS or Python source text.
 * Syntax-error tolerant: never throws on invalid syntax and reports `hasSyntaxError`.
 */
export function extractExportedSurface(
  registry: TreeSitterRegistry,
  language: SupportedLanguage,
  source: string,
): ExportedSurface {
  return registry.parse(language, source, (tree) => {
    const hasSyntaxError = tree.rootNode.hasError;
    const { symbols, starReexports } =
      language === "python" ? extractPythonSurface(tree.rootNode) : extractJsSurface(tree.rootNode);
    return {
      symbols,
      starReexports,
      hasSyntaxError,
    };
  });
}
