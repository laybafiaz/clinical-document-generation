import { BenchmarkArtifacts, objectReader } from "./benchmarks/artifacts";
import { BenchmarkStore } from "./benchmarks/store";
import { SearchV2Client, type SearchClient } from "./knowledge/v2/client";
import type { JWTVerifyGetKey } from "jose";
import { config as runtimeConfig, type Config } from "./config";
import { database, objectStore, type Database, type ObjectStore } from "./data";
import { MemoryObjectStore } from "./data/gcs";
import { DocumentsStore } from "./documents/store";
import { UnitsStore } from "./documents/units";
import { MemoryGenAI, VertexGenAI, type GenAI } from "./genai/vertex";
import { DemoGenAI } from "./genai/demo";
import { GeminiKeyGenAI } from "./genai/geminiKey";
import { aiMode } from "./genai/mode";
import { NotificationsStore } from "./notifications/store";
import { SessionsStore } from "./skill-sessions/store";
import { SkillsStore } from "./skills/store";
import { UsersStore } from "./users/store";

// Everything a request handler needs, built once per process from the
// configuration. Tests build one with an in-memory database and install it
// with setDeps().
export interface Deps {
  benchmarkArtifacts: Pick<BenchmarkArtifacts, "read">;
  benchmarks: Pick<BenchmarkStore, "read" | "outputsUri">;
  config: Config;
  db: Database;
  objects: ObjectStore;
  sessions: SessionsStore;
  skills: SkillsStore;
  users: UsersStore;
  notifications: NotificationsStore;
  documents: DocumentsStore;
  // Each document's sections, version by version (the canvas holds the live copy in memory).
  units: UnitsStore;
  searchV2: SearchClient;
  genai: GenAI;
  // Overridable key set for IAP assertions (tests sign with a local key).
  iapKeys?: JWTVerifyGetKey;
  now: () => Date;
}

const runtime = globalThis as typeof globalThis & { __docgenDeps?: Deps };

export function makeDeps(
  config: Config,
  db: Database,
  extra: Partial<
    Pick<Deps, "benchmarkArtifacts" | "benchmarks" | "objects" | "iapKeys" | "now" | "genai" | "searchV2">
  > = {},
): Deps {
  const now = extra.now ?? (() => new Date());
  const objects = extra.objects ?? new MemoryObjectStore(config.bucket || "memory");
  const genai =
    extra.genai ??
    (config.genaiProject ? new VertexGenAI(config.genaiProject, config.vertexLocation) : new MemoryGenAI());
  const searchV2 = extra.searchV2 ?? new SearchV2Client({ baseUrl: config.toolService, audience: config.toolAudience });
  const benchmarks =
    extra.benchmarks ??
    new BenchmarkStore({
      project: config.benchProject,
      dataset: config.benchDataset,
      location: config.benchLocation,
      bucket: config.benchBucket,
    });
  return {
    benchmarkArtifacts:
      extra.benchmarkArtifacts ??
      new BenchmarkArtifacts(
        config.benchBucket,
        (id) => benchmarks.outputsUri(id),
        objectReader(config.benchProject, config.benchBucket),
      ),
    benchmarks,
    config,
    db,
    objects,
    sessions: new SessionsStore(db, now),
    skills: new SkillsStore(db, objects, now),
    users: new UsersStore(db, 15_000, now),
    notifications: new NotificationsStore(db, now),
    documents: new DocumentsStore(db),
    units: new UnitsStore(db, now),
    searchV2,
    genai,
    iapKeys: extra.iapKeys,
    now,
  };
}

export function getDeps(): Deps {
  if (!runtime.__docgenDeps) {
    const config = runtimeConfig();
    // The running app: Vertex when a project is configured (makeDeps), else a Gemini API key, else the offline demo model.
    const mode = aiMode(config.genaiProject);
    const genai = mode === "key" ? new GeminiKeyGenAI(process.env.GEMINI_API_KEY!.trim()) : mode === "demo" ? new DemoGenAI() : undefined;
    runtime.__docgenDeps = makeDeps(config, database(config), { objects: objectStore(config), ...(genai ? { genai } : {}) });
  }
  return runtime.__docgenDeps;
}

export function setDeps(deps: Deps | undefined): void {
  runtime.__docgenDeps = deps;
}
