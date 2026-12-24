import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/browser",
  testMatch: "benchmarks.spec.ts",
  workers: 1,
  timeout: 60000,
  outputDir: "/tmp/docgen-web-benchmark-browser-results",
  reporter: "list",
  use: {
    baseURL: process.env.BENCHMARK_TEST_BASE_URL ?? "http://localhost:3003",
    browserName: "chromium",
    headless: true,
  },
  webServer:
    process.env.BENCHMARK_BROWSER_EXTERNAL === "1"
      ? undefined
      : {
          command:
            "ulimit -n 10240 && node --import tsx --import ./tests/benchmarks/bootstrap.mjs tests/benchmarks/server.ts",
          url: "http://localhost:3003/login",
          timeout: 120000,
          reuseExistingServer: false,
          env: {
            WATCHPACK_POLLING: "1000",
            DOCFORGE_AUTH_MODE: "dev",
            DOCFORGE_DEMO_PASSWORD: "demo",
            DOCFORGE_SECURE_COOKIES: "0",
            DOCGEN_WEB_DATA_BACKEND: "memory",
            DOCGEN_WEB_GCP_PROJECT: "",
            DOCGEN_WEB_GENAI_PROJECT: "",
            DOCGEN_WEB_TOOL_SERVICE: "",
            DOCGEN_WEB_BENCH_PROJECT: "",
            NEXT_DIST_DIR: ".next-benchmark-tests",
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
});
