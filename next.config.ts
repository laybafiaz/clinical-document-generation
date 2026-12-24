import { execSync } from "node:child_process";
import type { NextConfig } from "next";

const isDocker = process.env.BUILD_TARGET === "docker";

function buildId(): string {
  const fromEnv = (process.env.GIT_SHA || process.env.GITHUB_SHA || "").trim();
  if (fromEnv) return fromEnv.slice(0, 7);
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "local";
  }
}

const appVersion = process.env.npm_package_version || "0.1.0";
const shortVersion = appVersion.split(".").slice(0, 2).join(".");
const DOCFORGE_BUILD_ID = `${new Date().toISOString().slice(0, 10)}-${buildId()}`;

const nextConfig: NextConfig = {
  // Isolated browser walks measure requests without development effect replay.
  reactStrictMode: process.env.NEXT_DIST_DIR === ".next-knowledge-tests" ? false : undefined,
  allowedDevOrigins:
    process.env.NEXT_DIST_DIR === ".next-knowledge-tests" || process.env.NEXT_DIST_DIR?.startsWith(".next-benchmark-")
      ? ["host.docker.internal"]
      : undefined,
  experimental: { authInterrupts: true },
  generateBuildId: () => DOCFORGE_BUILD_ID,
  env: {
    NEXT_PUBLIC_APP_VERSION: shortVersion,
    NEXT_PUBLIC_BUILD_ID: DOCFORGE_BUILD_ID,
  },
  // Standalone server for the Cloud Run image (same pattern as marketing-app).
  output: isDocker ? "standalone" : undefined,
  // Two dev servers on one checkout corrupt a shared .next (turbopack write
  // conflicts). Verification instances set NEXT_DIST_DIR to stay isolated.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Keep puppeteer external to the server bundle; it resolves chromium at runtime.
  serverExternalPackages: ["puppeteer"],
  // The dev-tools badge sits exactly over the nav rail's avatar; keep demo
  // runs from `next dev` clean.
  devIndicators: false,
  async redirects() {
    return [
      { source: "/library", destination: "/knowledge/sources", permanent: false },
      { source: "/playground", destination: "/knowledge/sources", permanent: false },
      { source: "/playground/:docId", destination: "/knowledge/sources/:docId", permanent: false },
      {
        source: "/skills/s/:sessionId",
        destination: "/skills/sessions/:sessionId",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
