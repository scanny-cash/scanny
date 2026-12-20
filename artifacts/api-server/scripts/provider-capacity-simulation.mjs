import { build } from "esbuild";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

try {
  const result = await build({
    entryPoints: [resolve(packageRoot, "src/scripts/providerCapacityCli.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    write: false,
  });
  const source = Buffer.from(result.outputFiles[0].contents).toString("base64");
  await import(`data:text/javascript;base64,${source}`);
} catch {
  console.error("Could not run the isolated provider-capacity harness.");
  process.exitCode = 1;
}
