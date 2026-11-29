// Bundles src/main.ts into dist/main.js. The workspace packages (@priceland/engine,
// @priceland/client-solana) export TypeScript sources, which Node cannot run from a dependency,
// so they are inlined; every npm dependency (@solana/kit, ...) and Node built-ins stay external
// and resolve from node_modules at runtime. Type checking is `tsc -p tsconfig.build.json`.

import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";

const root = fileURLToPath(new URL("..", import.meta.url));
await rm(new URL("../dist", import.meta.url), { recursive: true, force: true });

await build({
  cwd: root,
  input: "src/main.ts",
  platform: "node",
  // Bare specifiers other than @priceland/* are npm packages or built-ins: keep them external.
  external: (id) => /^(node:|[a-z@])/.test(id) && !id.startsWith("@priceland/"),
  output: {
    file: "dist/main.js",
    format: "esm",
    sourcemap: true,
  },
});
