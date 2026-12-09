import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/coverage/**",
      "tools/out/**",
      "contracts/**",
      "test-results/**",
      "playwright-report/**",
      "apps/dashboard/public/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["tools/**/*.{mjs,ts}", "packages/*/src/bin/**/*.ts"],
    rules: { "no-console": "off" },
  },
);
