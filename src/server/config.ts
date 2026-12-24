import { randomBytes } from "node:crypto";
import { DEFAULT_DOCUMENT_MODEL, DOCUMENT_MODELS } from "./genai/models";

export type AuthMode = "iap" | "dev";
export type DataBackend = "bigquery" | "memory";

export interface Config {
  benchProject: string;
  benchDataset: string;
  benchLocation: string;
  benchBucket: string;
  authMode: AuthMode;
  iapAudience: string;
  // Demo personas offered beside IAP (DOCFORGE_IAP_DEMO_LOGIN=1). Only in iap mode.
  iapDemoLogin: boolean;
  demoPassword: string;
  sessionCookieName: string;
  sessionSecret: string;
  sessionTtlSeconds: number;
  secureCookies: boolean;
  dataBackend: DataBackend;
  gcpProject: string;
  bqDataset: string;
  bqLocation: string;
  bucket: string;
  // The project whose Vertex AI answers the model calls (Skill Studio chat, test documents, the assistant): the
  // data project with the bigquery backend. In memory mode DOCGEN_WEB_GENAI_PROJECT reaches the real model with
  // local data; empty means no model at all.
  genaiProject: string;
  // Gemini on this project answers on the global endpoint.
  vertexLocation: string;
  documentModel: string;
  assistantModel: string;
  readinessEnforced: boolean;
  // The native source service; null means its tools are unavailable.
  toolService: string | null;
  toolAudience: string | null;
}

// Keep the dev-mode secret stable across Next's module reloads.
const runtime = globalThis as typeof globalThis & { __docgenEphemeralSecret?: string };
const ephemeralSecret = (runtime.__docgenEphemeralSecret ??= randomBytes(32).toString("hex"));

const flag = (value: string | undefined): boolean => value === "1" || value === "true";
const text = (value: string | undefined, fallback = ""): string => (value ?? "").trim() || fallback;
// 1/true/yes/on, case-insensitive.
const enforceFlag = (value: string | undefined): boolean =>
  ["1", "true", "yes", "on"].includes((value ?? "").trim().toLowerCase());

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const authMode = text(env.DOCFORGE_AUTH_MODE, "dev").toLowerCase();
  if (authMode !== "iap" && authMode !== "dev") {
    throw new Error(`DOCFORGE_AUTH_MODE must be "iap" or "dev" (got "${authMode}"); the PingOne mode was removed`);
  }
  const gcpProject = text(env.DOCGEN_WEB_GCP_PROJECT);
  const dataBackend = text(env.DOCGEN_WEB_DATA_BACKEND, gcpProject ? "bigquery" : "memory");
  if (dataBackend !== "bigquery" && dataBackend !== "memory") {
    throw new Error('DOCGEN_WEB_DATA_BACKEND must be "bigquery" or "memory"');
  }
  const rawToolService = text(env.DOCGEN_WEB_TOOL_SERVICE);
  let toolService: string | null = null;
  const toolAudience = text(env.DOCGEN_WEB_TOOL_AUDIENCE) || null;
  function searchOrigin(value: string, key: string) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${key} must be a search service origin`);
    }
    const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      !(loopback || (url.protocol === "https:" && url.hostname.endsWith(".run.app")))
    )
      throw new Error(`${key} must be a loopback HTTP or Cloud Run HTTPS origin`);
    return url.origin;
  }
  if (rawToolService) toolService = searchOrigin(rawToolService, "DOCGEN_WEB_TOOL_SERVICE");
  if (toolAudience) {
    searchOrigin(toolAudience, "DOCGEN_WEB_TOOL_AUDIENCE");
    if (!toolAudience.startsWith("https:") || toolAudience.includes("---"))
      throw new Error("DOCGEN_WEB_TOOL_AUDIENCE must be the canonical service origin");
  }
  if (toolService?.includes("---") && !toolAudience)
    throw new Error("DOCGEN_WEB_TOOL_AUDIENCE is required for a tagged service");
  const genaiProjectOverride = text(env.DOCGEN_WEB_GENAI_PROJECT);
  if (genaiProjectOverride && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(genaiProjectOverride)) {
    throw new Error("DOCGEN_WEB_GENAI_PROJECT must be a GCP project ID");
  }
  const genaiProject = genaiProjectOverride || (dataBackend === "bigquery" ? gcpProject : "");
  const ttlRaw = text(env.SESSION_TTL_SECONDS, "28800");
  const sessionTtlSeconds = Number(ttlRaw);
  if (!/^\d+$/.test(ttlRaw) || sessionTtlSeconds < 60 || sessionTtlSeconds > 30 * 86400) {
    throw new Error("SESSION_TTL_SECONDS must be an integer number of seconds between 60 and 2592000");
  }
  const sessionSecret = text(env.SESSION_SECRET) || (authMode === "dev" ? ephemeralSecret : "");
  if (env.DOCFORGE_DEMO_PASSWORD !== undefined && env.DOCFORGE_DEMO_PASSWORD.trim() === "") {
    throw new Error("DOCFORGE_DEMO_PASSWORD must not be blank; unset it to use the default or set a password");
  }
  const config: Config = {
    benchProject: text(env.DOCGEN_WEB_BENCH_PROJECT),
    benchDataset: text(env.DOCGEN_WEB_BENCH_DATASET),
    benchLocation: text(env.DOCGEN_WEB_BENCH_LOCATION, "us-east4"),
    benchBucket: text(env.DOCGEN_WEB_BENCH_BUCKET),
    authMode,
    iapAudience: text(env.DOCFORGE_IAP_AUDIENCE),
    iapDemoLogin: authMode === "iap" && flag(env.DOCFORGE_IAP_DEMO_LOGIN),
    demoPassword: env.DOCFORGE_DEMO_PASSWORD ?? "demo",
    sessionCookieName: text(env.DOCFORGE_SESSION_COOKIE, "docforge_session"),
    sessionSecret,
    sessionTtlSeconds,
    secureCookies: flag(env.DOCFORGE_SECURE_COOKIES),
    dataBackend,
    gcpProject,
    bqDataset: text(env.DOCGEN_WEB_BQ_DATASET, "skill_dataset"),
    bqLocation: text(env.DOCGEN_WEB_BQ_LOCATION, "us-east4"),
    bucket: text(env.DOCGEN_WEB_BUCKET),
    genaiProject,
    vertexLocation: text(env.VERTEX_LOCATION, "global"),
    documentModel: text(env.DOCGEN_WEB_DOCUMENT_MODEL, DEFAULT_DOCUMENT_MODEL),
    assistantModel: text(env.DOCGEN_WEB_ASSISTANT_MODEL, "gemini-3.8-flash"),
    readinessEnforced: enforceFlag(env.DOCGEN_READINESS_ENFORCE),
    toolService,
    toolAudience,
  };
  if (!(DOCUMENT_MODELS as readonly string[]).includes(config.documentModel)) {
    throw new Error(`DOCGEN_WEB_DOCUMENT_MODEL must be one of: ${DOCUMENT_MODELS.join(", ")}`);
  }
  if (authMode === "iap") {
    if (sessionSecret.length < 32) throw new Error("SESSION_SECRET of at least 32 characters is required in iap mode");
    if (dataBackend !== "bigquery")
      throw new Error("iap mode requires the bigquery data backend (set DOCGEN_WEB_GCP_PROJECT)");
    if (!config.iapAudience) throw new Error("DOCFORGE_IAP_AUDIENCE is required in iap mode");
  }
  if (dataBackend === "bigquery") {
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(gcpProject))
      throw new Error("the bigquery backend needs DOCGEN_WEB_GCP_PROJECT set to a GCP project ID");
    if (!/^[A-Za-z0-9_]{1,1024}$/.test(config.bqDataset))
      throw new Error("DOCGEN_WEB_BQ_DATASET must be a BigQuery dataset ID");
    if (!/^[a-z][a-z0-9-]+$/.test(config.bqLocation))
      throw new Error("DOCGEN_WEB_BQ_LOCATION must be a BigQuery location");
    if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(config.bucket))
      throw new Error("the bigquery backend needs DOCGEN_WEB_BUCKET set to the skills bucket name");
  }
  return config;
}

let cached: Config | undefined;
export function config(): Config {
  return (cached ??= readConfig());
}
export function resetConfig(): void {
  cached = undefined;
}
