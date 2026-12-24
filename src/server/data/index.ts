import { BigQuery } from "@google-cloud/bigquery";
import { Storage } from "@google-cloud/storage";
import type { Config } from "../config";
import { BigQueryDatabase, type Database } from "./bigquery";
import { MemoryDatabase } from "./memory";
import { GcsObjectStore, MemoryObjectStore, type ObjectStore } from "./gcs";

// One database per process. The in-memory one survives Next's dev reloads
// through globalThis so a local session keeps its rows.
const runtime = globalThis as typeof globalThis & { __docgenMemoryDatabase?: MemoryDatabase; __docgenMemoryObjects?: MemoryObjectStore };

export function database(config: Config): Database {
  if (config.dataBackend === "memory") return (runtime.__docgenMemoryDatabase ??= new MemoryDatabase());
  return new BigQueryDatabase(new BigQuery({ projectId: config.gcpProject }), config.gcpProject, config.bqDataset, config.bqLocation);
}

export function objectStore(config: Config): ObjectStore {
  if (config.dataBackend === "memory") return (runtime.__docgenMemoryObjects ??= new MemoryObjectStore(config.bucket || "memory"));
  return new GcsObjectStore(new Storage({ projectId: config.gcpProject }), config.bucket);
}

export type { Database, Row, Scalar, ParamType, Types, Bound, Sort, CurrentQuery, HistoryQuery } from "./bigquery";
export { toDate, toJson, toNumber, toText } from "./values";
export type { ObjectStore } from "./gcs";
export { GcsObjectStore, MemoryObjectStore, safeSegment } from "./gcs";
