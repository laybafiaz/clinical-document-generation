import { describe, expect, it } from "vitest";
import { readConfig } from "@/server/config";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps } from "@/server/deps";
import { MemoryGenAI, VertexGenAI } from "@/server/genai/vertex";

const iapEnv = {
  DOCFORGE_AUTH_MODE: "iap",
  DOCFORGE_IAP_AUDIENCE: "/projects/1/global/backendServices/2",
  SESSION_SECRET: "s".repeat(40),
  DOCGEN_WEB_GCP_PROJECT: "prj-demo-docgen-dev01",
  DOCGEN_WEB_BQ_DATASET: "skill_dataset",
  DOCGEN_WEB_BQ_LOCATION: "us-east4",
  DOCGEN_WEB_BUCKET: "docgen-web-skills-prj-demo-docgen-dev01",
  DOCGEN_WEB_KNOWLEDGE_BUCKET: "bkt-ccms-docs-prj-demo-docgen-dev01",
};

describe("readConfig", () => {
  it("defaults to dev mode with the in-memory database and an ephemeral secret", () => {
    const config = readConfig({});
    expect(config.authMode).toBe("dev");
    expect(config.dataBackend).toBe("memory");
    expect(config.sessionSecret.length).toBeGreaterThanOrEqual(32);
    expect(config.sessionTtlSeconds).toBe(28800);
    expect(config.sessionCookieName).toBe("docforge_session");
    expect("backendUrl" in config).toBe(false);
    expect(config.iapDemoLogin).toBe(false);
  });
  it("reads the deployed iap configuration", () => {
    const config = readConfig({
      ...iapEnv,
      DOCFORGE_IAP_DEMO_LOGIN: "1",
      DOCFORGE_SECURE_COOKIES: "1",
      SESSION_TTL_SECONDS: "3600",
    });
    expect(config.authMode).toBe("iap");
    expect(config.dataBackend).toBe("bigquery");
    expect(config.iapDemoLogin).toBe(true);
    expect(config.secureCookies).toBe(true);
    expect(config.sessionTtlSeconds).toBe(3600);
    expect(config.gcpProject).toBe("prj-demo-docgen-dev01");
  });
  it("fails closed on unsafe or removed configuration", () => {
    expect(() => readConfig({ DOCFORGE_AUTH_MODE: "ping" })).toThrow(/DOCFORGE_AUTH_MODE/);
    expect(() => readConfig({ ...iapEnv, SESSION_SECRET: "short" })).toThrow(/SESSION_SECRET/);
    expect(() => readConfig({ ...iapEnv, DOCFORGE_IAP_AUDIENCE: "" })).toThrow(/DOCFORGE_IAP_AUDIENCE/);
    expect(() => readConfig({ ...iapEnv, DOCGEN_WEB_GCP_PROJECT: "" })).toThrow(/bigquery/);
    expect(() => readConfig({ ...iapEnv, DOCGEN_WEB_BQ_DATASET: "skill;DROP" })).toThrow(/DATASET/);
    expect(() => readConfig({ SESSION_TTL_SECONDS: "10" })).toThrow(/SESSION_TTL_SECONDS/);
    expect(() => readConfig({ SESSION_TTL_SECONDS: "soon" })).toThrow(/SESSION_TTL_SECONDS/);
    expect(() => readConfig({ DOCFORGE_DEMO_PASSWORD: "   " })).toThrow(/DOCFORGE_DEMO_PASSWORD must not be blank/);
  });
  it("keeps the default demo password when the variable is unset", () => {
    expect(readConfig({}).demoPassword).toBe("demo");
  });
  it("lets dev mode point at BigQuery explicitly and trims values", () => {
    const config = readConfig({
      DOCGEN_WEB_GCP_PROJECT: " prj-demo-docgen-dev01 ",
      DOCGEN_WEB_BUCKET: "docgen-web-skills-prj-demo-docgen-dev01",
      DOCGEN_WEB_KNOWLEDGE_BUCKET: "bkt-ccms-docs-prj-demo-docgen-dev01",
      DOCFORGE_SESSION_COOKIE: " my_cookie ",
    });
    expect(config.dataBackend).toBe("bigquery");
    expect(config.gcpProject).toBe("prj-demo-docgen-dev01");
    expect(config.sessionCookieName).toBe("my_cookie");
  });
});

describe("genai settings", () => {
  it("defaults vertexLocation, documentModel and assistantModel, and leaves readiness unenforced", () => {
    const config = readConfig({});
    expect(config.vertexLocation).toBe("global");
    expect(config.documentModel).toBe("gemini-3.8-flash");
    expect(config.assistantModel).toBe("gemini-3.8-flash");
    expect(config.readinessEnforced).toBe(false);
  });
  it("calls the model on the data project, or on DOCGEN_WEB_GENAI_PROJECT with local data, and nowhere by default", () => {
    expect(readConfig({}).genaiProject).toBe("");
    expect(readConfig(iapEnv).genaiProject).toBe("prj-demo-docgen-dev01");
    const local = readConfig({ DOCGEN_WEB_GENAI_PROJECT: " prj-demo-docgen-dev01 " });
    expect(local.dataBackend).toBe("memory");
    expect(local.genaiProject).toBe("prj-demo-docgen-dev01");
    expect(() => readConfig({ DOCGEN_WEB_GENAI_PROJECT: "Not A Project" })).toThrow(/DOCGEN_WEB_GENAI_PROJECT/);
  });
  it("rejects a document model that is not on the allow list", () => {
    expect(() => readConfig({ DOCGEN_WEB_DOCUMENT_MODEL: "nope" })).toThrow(/DOCGEN_WEB_DOCUMENT_MODEL/);
  });
  it("parses DOCGEN_READINESS_ENFORCE case-insensitively", () => {
    expect(readConfig({ DOCGEN_READINESS_ENFORCE: "YES" }).readinessEnforced).toBe(true);
    expect(readConfig({ DOCGEN_READINESS_ENFORCE: "1" }).readinessEnforced).toBe(true);
    expect(readConfig({ DOCGEN_READINESS_ENFORCE: "0" }).readinessEnforced).toBe(false);
    expect(readConfig({}).readinessEnforced).toBe(false);
  });
});

describe("bucket", () => {
  it("requires a bucket name for the bigquery backend and ignores it for memory", () => {
    const base = {
      SESSION_SECRET: "t".repeat(40),
      DOCGEN_WEB_GCP_PROJECT: "prj-demo-docgen-dev01",
      DOCGEN_WEB_KNOWLEDGE_BUCKET: "bkt-ccms-docs-prj-demo-docgen-dev01",
    };
    expect(() => readConfig({ ...base })).toThrow(/DOCGEN_WEB_BUCKET/);
    expect(() => readConfig({ ...base, DOCGEN_WEB_BUCKET: "Bad Name" })).toThrow(/DOCGEN_WEB_BUCKET/);
    expect(readConfig({ ...base, DOCGEN_WEB_BUCKET: "docgen-web-skills-prj-demo-docgen-dev01" }).bucket).toBe(
      "docgen-web-skills-prj-demo-docgen-dev01",
    );
    expect(readConfig({ SESSION_SECRET: "t".repeat(40) }).bucket).toBe("");
  });
});

describe("knowledge service settings", () => {
  it("ignores retired direct-store environment values", () => {
    const result = readConfig({
      DOCGEN_WEB_KNOWLEDGE_DATASET: "invalid;dataset",
      DOCGEN_WEB_KNOWLEDGE_BUCKET: "Invalid Bucket",
      DOCGEN_WEB_KNOWLEDGE_REVIEW: "1",
      DOCGEN_WEB_KNOWLEDGE_GENERATE: "1",
    });
    for (const key of ["knowledgeDataset", "knowledgeBucket", "knowledgeReviewMode", "knowledgeGeneratedAnswers"])
      expect(key in result).toBe(false);
    expect(result.toolService).toBeNull();
  });
  it("accepts the tool service as a loopback http URL or a Cloud Run https URL, nothing else", () => {
    expect(readConfig({ DOCGEN_WEB_TOOL_SERVICE: "http://127.0.0.1:3101" }).toolService).toBe("http://127.0.0.1:3101");
    expect(
      readConfig({ DOCGEN_WEB_TOOL_SERVICE: "https://run-docgen-tools-dev-abc123-uk.a.run.app" }).toolService,
    ).toBe("https://run-docgen-tools-dev-abc123-uk.a.run.app");
    for (const bad of ["https://example.com", "http://10.0.0.1:3101", "ftp://127.0.0.1:1"]) {
      expect(() => readConfig({ DOCGEN_WEB_TOOL_SERVICE: bad }), bad).toThrow(/DOCGEN_WEB_TOOL_SERVICE/);
    }
  });
});

describe("the model client", () => {
  it("is Vertex AI whenever a model project is set, the in-memory double otherwise", () => {
    expect(
      makeDeps(readConfig({ DOCGEN_WEB_GENAI_PROJECT: "prj-demo-docgen-dev01" }), new MemoryDatabase()).genai,
    ).toBeInstanceOf(VertexGenAI);
    expect(makeDeps(readConfig({}), new MemoryDatabase()).genai).toBeInstanceOf(MemoryGenAI);
  });
});
