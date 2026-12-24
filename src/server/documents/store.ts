import type { Database, Types } from "../data/bigquery";
import { toDate, toJson, toNumber, toText } from "../data/values";
import { DOCUMENT_WRITE_CONFLICT, HttpError, WRITE_CONFLICT } from "../errors";
import { normalizeEmail } from "../../shared/email";
import { readStoredAnswers, type StoredAnswers } from "../../lib/questions";

export interface DocumentAudit {
  at: string;
  at_iso: string;
  who: string;
  action: string;
}

export interface DocumentRecord {
  id: string;
  title: string;
  kicker: string;
  type: string;
  skill_id: string;
  skill_version: string;
  // draft | review | approved
  status: string;
  version: number;
  access: string;
  owner: string;
  updated_label: string;
  read_only: boolean;
  bootstrapped: boolean;
  audit: DocumentAudit[];
  // Which library sources this document may ground on; `upload:<skill>:<file>` names a skill's file.
  source_ids: string[];
  doc_gs_uri: string;
  // The author's instructions for the document agents, given at creation; absent when none. Never logged.
  instructions?: string;
  // The author's answers to what the skill asks before generation (lib/questions.ts), as JSON in a nullable
  // STRING column. Absent on rows written before the column existed, and on documents never asked.
  inputs?: StoredAnswers | null;
}

const TABLE = "document_versions";
const COLUMNS = ["id", "title", "kicker", "type", "skill_id", "skill_version", "status", "version", "access", "owner", "updated_label", "read_only", "bootstrapped", "audit", "source_ids", "doc_gs_uri", "instructions", "inputs"];
const TYPES: Types = {
  id: "STRING",
  title: "STRING",
  kicker: "STRING",
  type: "STRING",
  skill_id: "STRING",
  skill_version: "STRING",
  status: "STRING",
  version: "FLOAT64",
  access: "STRING",
  owner: "STRING",
  updated_label: "STRING",
  read_only: "BOOL",
  bootstrapped: "BOOL",
  audit: "JSON",
  source_ids: "JSON",
  doc_gs_uri: "STRING",
  instructions: "STRING",
  written_at: "TIMESTAMP",
  inputs: "STRING",
};

// Home reads the latest row per document. The page appends a row when an
// author starts one; section text stays with the document canvas.
export class DocumentsStore {
  constructor(private readonly db: Database) {}

  async list(): Promise<DocumentRecord[]> {
    const rows = await this.db.current(TABLE, { key: "id", columns: COLUMNS });
    return rows.map(fromRow).filter((document) => document.status !== "deleted");
  }

  async ownedBy(email: string): Promise<DocumentRecord[]> {
    const needle = normalizeEmail(email);
    return (await this.list()).filter((document) => normalizeEmail(document.owner) === needle);
  }

  // Documents that came from a skill run.
  async generated(): Promise<DocumentRecord[]> {
    return (await this.list()).filter((document) => !document.read_only && (document.skill_id || document.bootstrapped));
  }

  async currentOf(id: string): Promise<{ document: DocumentRecord; writtenAt: Date } | undefined> {
    const rows = await this.db.current(TABLE, {
      key: "id",
      columns: [...COLUMNS, "written_at"],
      scope: { id: { value: id, type: "STRING" } },
    });
    const row = rows[0];
    if (!row) return undefined;
    const document = fromRow(row);
    if (document.status === "deleted") return undefined;
    return { document, writtenAt: toDate(row.written_at) ?? new Date(0) };
  }

  // Whether any row was ever written for this id, a deleted document's included: an id once used is never handed
  // out again, so a new document can't meet an old one's sections or files.
  async used(id: string): Promise<boolean> {
    const rows = await this.db.current(TABLE, {
      key: "id",
      columns: ["id"],
      scope: { id: { value: id, type: "STRING" } },
    });
    return rows.length > 0;
  }

  // A write over a row read (expectedWrittenAt) is stamped strictly after that row (laterThan), so it is the
  // current row from then on: the current-row query orders by written_at alone, with no tie-breaker.
  async record(document: DocumentRecord, when: Date, expectedWrittenAt?: Date): Promise<boolean> {
    const writtenAt = expectedWrittenAt === undefined ? when : laterThan(when, expectedWrittenAt);
    const row = {
      id: document.id,
      title: document.title,
      kicker: document.kicker,
      type: document.type,
      skill_id: document.skill_id,
      skill_version: document.skill_version,
      status: document.status,
      version: document.version,
      access: document.access,
      owner: document.owner,
      updated_label: document.updated_label,
      read_only: document.read_only,
      bootstrapped: document.bootstrapped,
      audit: JSON.stringify(document.audit),
      source_ids: JSON.stringify(document.source_ids),
      doc_gs_uri: document.doc_gs_uri,
      instructions: document.instructions || null,
      written_at: writtenAt,
      inputs: document.inputs ? JSON.stringify(document.inputs) : null,
    };
    if (expectedWrittenAt === undefined) {
      await this.db.insert(TABLE, row, TYPES);
      return true;
    }
    const wrote = await this.db.insertIfCurrent(
      TABLE,
      row,
      TYPES,
      { column: "id", value: document.id, type: "STRING" },
      "written_at",
      { column: "written_at", value: expectedWrittenAt, type: "TIMESTAMP" },
    );
    if (!wrote) throw new HttpError(409, WRITE_CONFLICT, DOCUMENT_WRITE_CONFLICT);
    return true;
  }

  // The list hides a document whose latest row is deleted, so the canvas does not rebuild it after a restart.
  // Written only over the row read (a write in between is a 409 conflict), so it never undoes that write.
  async remove(id: string, who: string, when: Date): Promise<void> {
    const current = await this.currentOf(id);
    if (!current) return;
    const { document, writtenAt } = current;
    // The tombstone's own time, after the row it replaces, so it always wins and its audit line says when.
    const at = laterThan(when, writtenAt);
    await this.record(
      {
        ...document,
        status: "deleted",
        updated_label: "Deleted",
        audit: [...document.audit, { at: "Deleted", at_iso: at.toISOString(), who, action: "Deleted" }],
      },
      at,
      writtenAt,
    );
  }
}

// `when`, or one millisecond after `previous` when the clock reads the same instant or earlier.
function laterThan(when: Date, previous: Date): Date {
  return when.getTime() > previous.getTime() ? when : new Date(previous.getTime() + 1);
}

function fromRow(row: Record<string, unknown>): DocumentRecord {
  const audit = toJson<unknown[]>(row.audit);
  const sources = toJson<unknown[]>(row.source_ids);
  const instructions = toText(row.instructions);
  return {
    id: toText(row.id),
    title: toText(row.title),
    kicker: toText(row.kicker),
    type: toText(row.type),
    skill_id: toText(row.skill_id),
    skill_version: toText(row.skill_version),
    status: toText(row.status) || "draft",
    version: toNumber(row.version) ?? 0,
    access: toText(row.access),
    owner: toText(row.owner),
    updated_label: toText(row.updated_label),
    read_only: row.read_only === true,
    bootstrapped: row.bootstrapped === true,
    audit: Array.isArray(audit)
      ? audit.map((item) => {
          const entry = (item ?? {}) as Record<string, unknown>;
          return { at: toText(entry.at), at_iso: toText(entry.at_iso), who: toText(entry.who), action: toText(entry.action) };
        })
      : [],
    source_ids: Array.isArray(sources) ? sources.map(toText).filter(Boolean) : [],
    doc_gs_uri: toText(row.doc_gs_uri),
    ...(instructions ? { instructions } : {}),
    inputs: readStoredAnswers(toJson(row.inputs)),
  };
}
