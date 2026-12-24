import { defineConfig } from "@playwright/test";
const external = process.env.KNOWLEDGE_BROWSER_EXTERNAL === "1";
const rehearsal = process.env.KNOWLEDGE_REHEARSAL === "1";
export default defineConfig({
  testDir: "tests/browser",
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  outputDir: "/tmp/docgen-web-browser-results",
  reporter: "list",
  grep: rehearsal ? /@operator/ : undefined,
  grepInvert: rehearsal ? undefined : /@operator/,
  use: {
    baseURL: process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3001",
    browserName: "chromium",
    headless: true,
    screenshot: "off",
    video: "off",
    trace: "off",
  },
  webServer:
    rehearsal || external
      ? undefined
      : [
          {
            command: "npx tsx tests/knowledge/v2/server.ts",
            url: "http://127.0.0.1:8022/health",
            reuseExistingServer: false,
          },
          {
            command: "ulimit -n 10240 && npm run dev -- --webpack",
            url: "http://localhost:3001/login",
            reuseExistingServer: false,
            timeout: 120000,
            env: {
              WATCHPACK_POLLING: "1000",
              DOCFORGE_AUTH_MODE: "dev",
              DOCFORGE_DEMO_PASSWORD: "demo",
              DOCFORGE_SECURE_COOKIES: "0",
              DOCFORGE_IAP_DEMO_LOGIN: "0",
              DOCGEN_WEB_DATA_BACKEND: "memory",
              DOCGEN_WEB_GCP_PROJECT: "",
              DOCGEN_WEB_GENAI_PROJECT: "",
              DOCGEN_WEB_TOOL_SERVICE: "http://127.0.0.1:8022",
              DOCGEN_WEB_TOOL_AUDIENCE: "",
              DOCGEN_WEB_KNOWLEDGE_GENERATE: "0",
              DOCGEN_WEB_KNOWLEDGE_REVIEW: "0",
              AGENTS_URL: "",
              DOCGEN_AGENTS_URL: "",
              NEXT_DIST_DIR: ".next-knowledge-tests",
              NEXT_TELEMETRY_DISABLED: "1",
            },
          },
        ],
});
