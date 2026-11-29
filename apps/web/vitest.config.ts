import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("./src", import.meta.url));
const rulebook = fileURLToPath(new URL("../../rulebook", import.meta.url));
const emptyModule = fileURLToPath(new URL("./src/test/empty-module.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${src}/` },
      { find: /^@rulebook\//, replacement: `${rulebook}/` },
      // `server-only` throws outside a React Server bundle; server modules are unit-tested in Node.
      { find: /^server-only$/, replacement: emptyModule },
    ],
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
