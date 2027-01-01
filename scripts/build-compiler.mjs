import { build } from "esbuild";
import { mkdirSync } from "node:fs";

mkdirSync("compiler/dist", { recursive: true });

await build({
  entryPoints: ["compiler/src/index.ts"],
  outfile: "compiler/dist/index.mjs",
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
});

await build({
  entryPoints: ["compiler/src/cli.ts"],
  outfile: "compiler/dist/noctis.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  banner: { js: "#!/usr/bin/env node" },
});

console.log("built compiler/dist/index.mjs and compiler/dist/noctis.mjs");
