import path from "node:path";
import {
  buildModuleGraphFromDirectory,
  computeDownstreamImpact,
} from "../packages/analyzer/dist/index.js";

async function main(): Promise<void> {
  const targetDir = process.argv[2] ?? path.resolve(import.meta.dirname, "..");
  const start = performance.now();
  const graph = await buildModuleGraphFromDirectory(targetDir);
  const parseMs = performance.now() - start;

  let edgeCount = 0;
  for (const targets of graph.forward.values()) {
    edgeCount += targets.length;
  }

  const sampleNode = graph.nodes[0];
  const impactStart = performance.now();
  const impact =
    sampleNode !== undefined
      ? computeDownstreamImpact(graph, [sampleNode])
      : { findings: [], impactedFiles: [], truncated: false };
  const impactMs = performance.now() - impactStart;

  process.stdout.write(
    JSON.stringify(
      {
        targetDir,
        nodes: graph.nodes.length,
        edges: edgeCount,
        syntaxErrorFiles: graph.syntaxErrorFiles.length,
        skippedOversizeFiles: graph.skippedOversizeFiles.length,
        truncatedByCap: graph.truncatedByCap,
        parseMs: Math.round(parseMs * 100) / 100,
        impactSampleNode: sampleNode ?? null,
        impactFindings: impact.findings.length,
        impactMs: Math.round(impactMs * 100) / 100,
      },
      null,
      2,
    ) + "\n",
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
