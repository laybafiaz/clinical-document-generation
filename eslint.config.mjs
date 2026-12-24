import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-benchmark-*/**",
    ".next-knowledge-tests/**",
    ".next-knowledge-rehearsal/**",
    "**/.next/**",
    "**/.venv/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "api/**",
  ]),
  {
    // Browser-side code never imports server modules; it calls /api routes.
    files: [
      "src/components/**/*.{ts,tsx}",
      "src/contexts/**/*.{ts,tsx}",
      "src/lib/client/**/*.{ts,tsx}",
      "src/client/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/server", "@/server/*", "**/server/*"],
              message: "Server-only code. Call an /api route instead.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
