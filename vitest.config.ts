import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/dashboard/src/**/*.test.ts"],
    exclude: ["**/*.anvil.test.ts", "**/node_modules/**"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts", "apps/dashboard/src/data/**/*.ts"],
      exclude: ["**/index.ts", "**/bin/**", "**/*.anvil.test.ts", "packages/devnet/src/**"],
      reporter: ["text-summary", "lcov"],
      thresholds: { lines: 85, functions: 85, branches: 75 },
    },
  },
});
