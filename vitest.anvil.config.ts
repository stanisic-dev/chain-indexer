import { defineConfig } from "vitest/config";

/** Integration tests that need a local `anvil` binary (Foundry). One anvil per file, sequential. */
export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.anvil.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
