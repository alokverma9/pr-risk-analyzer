import type {
  ExportedSurface,
  ExportedSymbol,
  FunctionOverload,
  SurfaceParam,
} from "./surface-extractor.js";

export type BreakingChangeKind =
  "removed_export" | "signature_change" | "renamed_export" | "type_changed";

export interface BreakingChangeFinding {
  file: string;
  kind: BreakingChangeKind;
  symbol: string;
  newSymbol?: string | undefined;
  confidence: "high" | "low";
  unverified: boolean;
  detail: string;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));

  for (let i = 0; i <= m; i++) {
    const row = dp[i];
    if (row !== undefined) {
      row[0] = i;
    }
  }
  for (let j = 0; j <= n; j++) {
    const firstRow = dp[0];
    if (firstRow !== undefined) {
      firstRow[j] = j;
    }
  }

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const prevRow = dp[i - 1];
      const currRow = dp[i];
      if (prevRow !== undefined && currRow !== undefined) {
        const del = (prevRow[j] ?? 0) + 1;
        const ins = (currRow[j - 1] ?? 0) + 1;
        const sub = (prevRow[j - 1] ?? 0) + cost;
        currRow[j] = Math.min(del, ins, sub);
      }
    }
  }

  return dp[m]?.[n] ?? Math.max(m, n);
}

function nameSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) {
    return 1;
  }
  return 1 - levenshtein(a.toLowerCase(), b.toLowerCase()) / maxLen;
}

function isParamOptional(param: SurfaceParam): boolean {
  return param.isOptional || param.hasDefault || param.isRest;
}

function isSignatureCompatible(
  baseParams: readonly SurfaceParam[],
  headParams: readonly SurfaceParam[],
): { compatible: boolean; reason?: string } {
  const baseHasRest = baseParams.some((p) => p.isRest);
  const headHasRest = headParams.some((p) => p.isRest);

  if (!headHasRest && headParams.length < baseParams.length) {
    const removed = baseParams.slice(headParams.length);
    if (!removed.every((p) => p.isRest)) {
      return {
        compatible: false,
        reason: `Parameter '${removed[0]?.name ?? "param"}' was removed`,
      };
    }
  }

  const minLen = Math.min(baseParams.length, headParams.length);
  for (let i = 0; i < minLen; i++) {
    const bp = baseParams[i];
    const hp = headParams[i];
    if (bp === undefined || hp === undefined) {
      continue;
    }
    if (isParamOptional(bp) && !isParamOptional(hp)) {
      return {
        compatible: false,
        reason: `Parameter '${hp.name}' changed from optional to required`,
      };
    }
  }

  if (!baseHasRest && headParams.length > baseParams.length) {
    for (let i = baseParams.length; i < headParams.length; i++) {
      const hp = headParams[i];
      if (hp !== undefined && !isParamOptional(hp)) {
        return {
          compatible: false,
          reason: `Required parameter '${hp.name}' was added`,
        };
      }
    }
  }

  return { compatible: true };
}

function checkOverloadsCompatible(
  baseOverloads: readonly FunctionOverload[],
  headOverloads: readonly FunctionOverload[],
): { compatible: boolean; reason?: string } {
  for (const baseOv of baseOverloads) {
    const satisfied = headOverloads.some(
      (headOv) => isSignatureCompatible(baseOv.params, headOv.params).compatible,
    );
    if (!satisfied) {
      return {
        compatible: false,
        reason: `Function overload (${baseOv.params.map((p) => p.name).join(", ")}) is no longer compatible`,
      };
    }
  }
  return { compatible: true };
}

function hasTypeOnlyChange(baseSym: ExportedSymbol, headSym: ExportedSymbol): string | null {
  if (
    baseSym.typeText !== undefined &&
    headSym.typeText !== undefined &&
    baseSym.typeText !== headSym.typeText
  ) {
    return `Type definition for '${baseSym.name}' changed`;
  }

  if (
    baseSym.returnType !== undefined &&
    headSym.returnType !== undefined &&
    baseSym.returnType !== headSym.returnType
  ) {
    return `Return type of '${baseSym.name}' changed from '${baseSym.returnType}' to '${headSym.returnType}'`;
  }

  const baseParams = baseSym.params ?? [];
  const headParams = headSym.params ?? [];
  const minLen = Math.min(baseParams.length, headParams.length);
  for (let i = 0; i < minLen; i++) {
    const bp = baseParams[i];
    const hp = headParams[i];
    if (
      bp?.typeAnnotation !== undefined &&
      hp?.typeAnnotation !== undefined &&
      bp.typeAnnotation !== hp.typeAnnotation
    ) {
      return `Parameter '${hp.name}' type changed from '${bp.typeAnnotation}' to '${hp.typeAnnotation}'`;
    }
  }

  return null;
}

function findRenameMatches(
  baseOnly: readonly ExportedSymbol[],
  headOnly: readonly ExportedSymbol[],
): Array<{ base: ExportedSymbol; head: ExportedSymbol }> {
  const candidates: Array<{ base: ExportedSymbol; head: ExportedSymbol; score: number }> = [];

  for (const b of baseOnly) {
    if (b.name === "default") {
      continue;
    }
    for (const h of headOnly) {
      if (h.name === "default" || b.kind !== h.kind) {
        continue;
      }
      if (b.kind === "function" && (b.params?.length ?? 0) !== (h.params?.length ?? 0)) {
        continue;
      }
      const sim = nameSimilarity(b.name, h.name);
      const sameNonZeroParams =
        b.kind === "function" &&
        (b.params?.length ?? 0) > 0 &&
        b.params?.map((p) => p.name).join(",") === h.params?.map((p) => p.name).join(",");

      if (sim >= 0.5 || (sameNonZeroParams && sim >= 0.3)) {
        candidates.push({ base: b, head: h, score: sim + (sameNonZeroParams ? 0.25 : 0) });
      }
    }
  }

  candidates.sort((a, b) =>
    b.score !== a.score
      ? b.score - a.score
      : a.base.name.localeCompare(b.base.name) || a.head.name.localeCompare(b.head.name),
  );

  const usedBase = new Set<string>();
  const usedHead = new Set<string>();
  const matches: Array<{ base: ExportedSymbol; head: ExportedSymbol }> = [];

  for (const c of candidates) {
    if (usedBase.has(c.base.name) || usedHead.has(c.head.name)) {
      continue;
    }
    usedBase.add(c.base.name);
    usedHead.add(c.head.name);
    matches.push({ base: c.base, head: c.head });
  }

  return matches;
}

/**
 * Purely diffs two `ExportedSurface` snapshots (`base` vs `head`) for a single file
 * and returns deterministic breaking-change findings.
 */
export function diffExportedSurfaces(
  filePath: string,
  base: ExportedSurface | null,
  head: ExportedSurface | null,
): BreakingChangeFinding[] {
  if (base === null) {
    return [];
  }

  const findings: BreakingChangeFinding[] = [];

  if (head === null) {
    for (const sym of base.symbols) {
      findings.push({
        file: filePath,
        kind: "removed_export",
        symbol: sym.name,
        confidence: "high",
        unverified: false,
        detail: `Exported ${sym.kind} '${sym.name}' was removed (file deleted)`,
      });
    }
    for (const star of base.starReexports) {
      findings.push({
        file: filePath,
        kind: "removed_export",
        symbol: `* from ${star}`,
        confidence: "high",
        unverified: false,
        detail: `Barrel re-export '* from "${star}"' was removed (file deleted)`,
      });
    }
    return findings;
  }

  const baseMap = new Map(base.symbols.map((s) => [s.name, s]));
  const headMap = new Map(head.symbols.map((s) => [s.name, s]));

  const baseOnly = base.symbols.filter((s) => !headMap.has(s.name));
  const headOnly = head.symbols.filter((s) => !baseMap.has(s.name));

  const renames = findRenameMatches(baseOnly, headOnly);
  const renamedBaseNames = new Set(renames.map((r) => r.base.name));

  for (const { base: b, head: h } of renames) {
    findings.push({
      file: filePath,
      kind: "renamed_export",
      symbol: b.name,
      newSymbol: h.name,
      confidence: "low",
      unverified: false,
      detail: `Exported ${b.kind} '${b.name}' may have been renamed to '${h.name}'`,
    });
  }

  for (const sym of baseOnly) {
    if (renamedBaseNames.has(sym.name)) {
      continue;
    }
    findings.push({
      file: filePath,
      kind: "removed_export",
      symbol: sym.name,
      confidence: "high",
      unverified: false,
      detail: `Exported ${sym.kind} '${sym.name}' was removed`,
    });
  }

  const headStars = new Set(head.starReexports);
  for (const star of base.starReexports) {
    if (!headStars.has(star)) {
      findings.push({
        file: filePath,
        kind: "removed_export",
        symbol: `* from ${star}`,
        confidence: "high",
        unverified: false,
        detail: `Barrel re-export '* from "${star}"' was removed`,
      });
    }
  }

  for (const [name, baseSym] of baseMap.entries()) {
    const headSym = headMap.get(name);
    if (headSym === undefined) {
      continue;
    }

    if (
      baseSym.kind !== headSym.kind &&
      baseSym.kind !== "reexport" &&
      headSym.kind !== "reexport"
    ) {
      findings.push({
        file: filePath,
        kind: "signature_change",
        symbol: name,
        confidence: "high",
        unverified: false,
        detail: `Export '${name}' changed kind from '${baseSym.kind}' to '${headSym.kind}'`,
      });
      continue;
    }

    let hasSigChange = false;
    let isOverloaded = false;
    if (
      baseSym.overloads !== undefined &&
      headSym.overloads !== undefined &&
      (baseSym.overloads.length > 1 || headSym.overloads.length > 1)
    ) {
      isOverloaded = true;
      const ovCheck = checkOverloadsCompatible(baseSym.overloads, headSym.overloads);
      if (!ovCheck.compatible) {
        hasSigChange = true;
        findings.push({
          file: filePath,
          kind: "signature_change",
          symbol: name,
          confidence: "high",
          unverified: false,
          detail: ovCheck.reason ?? `Overload signature changed for '${name}'`,
        });
      }
    } else if (baseSym.params !== undefined && headSym.params !== undefined) {
      const sigCheck = isSignatureCompatible(baseSym.params, headSym.params);
      if (!sigCheck.compatible) {
        hasSigChange = true;
        findings.push({
          file: filePath,
          kind: "signature_change",
          symbol: name,
          confidence: "high",
          unverified: false,
          detail: sigCheck.reason ?? `Signature changed for '${name}'`,
        });
      }
    }

    if (!hasSigChange && !isOverloaded) {
      const typeChangeDetail = hasTypeOnlyChange(baseSym, headSym);
      if (typeChangeDetail !== null) {
        findings.push({
          file: filePath,
          kind: "type_changed",
          symbol: name,
          confidence: "low",
          unverified: true,
          detail: typeChangeDetail,
        });
      }
    }
  }

  return findings;
}
