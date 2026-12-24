import type { Database, Row, Types } from "../data/bigquery";
import type { ObjectStore } from "../data/gcs";
import { toDate, toJson, toNumber, toText } from "../data/values";
import { HttpError, SKILL_WRITE_CONFLICT, WRITE_CONFLICT } from "../errors";
import { SkillRecord, type SkillMessage } from "../../shared/api/skills";
import { chatJsonPath, readMessages, skillFilePath, skillMdPath, skillPrefix, writeWorkspace } from "./workspace";

const TABLE = "skill_versions";
const ORDER_BY = "created_at";
const READ_COLUMNS = ["skill_id", "version", "status", "raw", "created_at", "created_by"];
const HISTORY_COLUMNS = ["version", "title", "status", "write_kind", "created_at", "created_by", "raw"];
const ROW_TYPES: Types = {
  skill_id: "STRING", version: "INT64", title: "STRING", status: "STRING", raw: "STRING", write_kind: "STRING",
  created_at: "TIMESTAMP", created_by: "STRING", workspace_gs_uri: "STRING", skill_md_gs_uri: "STRING", chat_json_gs_uri: "STRING",
};
// sections and affected_section_ids are never written: section content lives
// in raw and skill.md, and BigQuery fills a REPEATED column left out of the
// INSERT with [].
const FILES_TYPE = { structArray: { file_id: "STRING", name: "STRING", kind: "STRING", stage: "STRING", content_type: "STRING", size: "INT64", uploaded_by: "STRING", gcs_uri: "STRING" } } as const;

export interface SkillHistoryRow {
  version: number;
  title: string;
  status: string;
  write_kind: string;
  created_at: Date | null;
  created_by: string;
  raw: string;
}

export interface SkillWrite {
  writeKind: string;
  // An e-mail; the service resolves display names before calling. Empty falls back to the owner.
  createdBy: string;
  // The integer row the caller loaded. A second instance that already wrote
  // is refused with 409 write_conflict instead of sharing the same next version.
  expectedRowVersion?: number;
}

// The JSON that goes into skill_versions.raw: the record without the chat
// (chat.json) and without session_events (never persisted).
export function rawJson(record: SkillRecord): string {
  const { messages: _messages, session_events: _events, ...rest } = record as Record<string, unknown>;
  return JSON.stringify(rest);
}

const scope = (skillId: string) => ({ skill_id: { value: skillId, type: "STRING" as const } });

export class SkillsStore {
  private cache: { at: number; records: SkillRecord[] } | null = null;

  constructor(
    private readonly db: Database,
    private readonly objects: ObjectStore,
    private readonly now: () => Date = () => new Date(),
    private readonly ttlMs = 15_000,
  ) {}

  // Every current, non-deleted skill. Cached per instance for ttlMs; this
  // instance's own writes drop the cache. Correctness never depends on it:
  // single-skill reads bypass it.
  async list(): Promise<SkillRecord[]> {
    const at = this.now().getTime();
    if (this.cache && at - this.cache.at < this.ttlMs) return this.cache.records;
    const rows = await this.db.current(TABLE, { key: "skill_id", columns: READ_COLUMNS, orderBy: ORDER_BY });
    const records = rows.filter((row) => toText(row.status) !== "deleted").flatMap((row) => fromRow(row) ?? []);
    this.cache = { at, records };
    return records;
  }

  async get(skillId: string): Promise<SkillRecord | undefined> {
    return (await this.getCurrent(skillId))?.record;
  }

  async getCurrent(skillId: string): Promise<{ record: SkillRecord; rowVersion: number } | undefined> {
    const rows = await this.db.current(TABLE, { key: "skill_id", columns: READ_COLUMNS, orderBy: ORDER_BY, scope: scope(skillId) });
    const row = rows[0];
    if (!row || toText(row.status) === "deleted") return undefined;
    const record = fromRow(row);
    if (!record) return undefined;
    return { record, rowVersion: toNumber(row.version) ?? 0 };
  }

  messages(skillId: string): Promise<SkillMessage[]> {
    return readMessages(this.objects, skillId);
  }

  // Rows come back newest first. A tombstone closes the chain that precedes
  // it (an id reused after a rename or delete starts a new chain), so only
  // the rows before the first tombstone belong to the current occupant.
  async history(skillId: string): Promise<SkillHistoryRow[]> {
    const rows = await this.db.history(TABLE, { columns: HISTORY_COLUMNS, scope: scope(skillId), sort: [{ column: "version", direction: "DESC" }] });
    const cutoff = rows.findIndex((row) => toText(row.status) === "deleted");
    const current = cutoff === -1 ? rows : rows.slice(0, cutoff);
    return current.map((row) => ({
      version: toNumber(row.version) ?? 0,
      title: toText(row.title),
      status: toText(row.status),
      write_kind: toText(row.write_kind),
      created_at: toDate(row.created_at),
      created_by: toText(row.created_by),
      raw: toText(row.raw),
    }));
  }

  // One version row per mutation. The integer version is the current row's plus
  // one. A second writer that read the same current row is refused instead of
  // inserting a duplicate version number.
  //
  // DECIDED: the version is checked and the row claimed (insertUnlessExists)
  // before skill.md and chat.json are written, so a refused write leaves the
  // workspace exactly as the winning writer left it: a stale chat turn or test
  // run never puts its lines in the chat. The row names the objects by their
  // fixed paths; they are written right after it. Should that write fail, the
  // row stands with the previous objects and the error reaches the caller.
  async append(record: SkillRecord, messages: SkillMessage[], write: SkillWrite): Promise<number> {
    const uris = { skillMdUri: this.objects.uri(skillMdPath(record.id)), chatJsonUri: this.objects.uri(chatJsonPath(record.id)) };
    const current = await this.db.current(TABLE, { key: "skill_id", columns: ["version"], orderBy: ORDER_BY, scope: scope(record.id) });
    const currentVersion = toNumber(current[0]?.version) ?? 0;
    if (write.expectedRowVersion !== undefined && currentVersion !== write.expectedRowVersion) {
      throw new HttpError(409, WRITE_CONFLICT, SKILL_WRITE_CONFLICT);
    }
    const version = currentVersion + 1;
    const row: Row = {
      skill_id: record.id,
      version,
      title: record.name,
      status: record.status,
      raw: rawJson(record),
      write_kind: write.writeKind,
      created_at: this.now(),
      created_by: write.createdBy || record.owner,
      workspace_gs_uri: this.objects.uri(skillPrefix(record.id)),
      skill_md_gs_uri: uris.skillMdUri,
      chat_json_gs_uri: uris.chatJsonUri,
    };
    const types: Types = { ...ROW_TYPES };
    if (record.files.length) {
      types.skill_files = FILES_TYPE;
      row.skill_files = record.files.map((file) => ({
        file_id: file.id,
        name: file.name,
        kind: file.kind,
        stage: file.stage,
        content_type: file.content_type,
        size: Math.trunc(file.size),
        uploaded_by: file.uploaded_by,
        gcs_uri: this.objects.uri(skillFilePath(record.id, file)),
      }));
    }
    const wrote = await this.db.insertUnlessExists(TABLE, row, types, {
      skill_id: { value: record.id, type: "STRING" },
      version: { value: version, type: "INT64" },
    });
    if (!wrote) throw new HttpError(409, WRITE_CONFLICT, SKILL_WRITE_CONFLICT);
    this.invalidate();
    await writeWorkspace(this.objects, record, messages);
    return version;
  }

  // Retire an id: list() hides status 'deleted'. No object
  // is written, so a moved workspace is not re-created under the old prefix.
  async tombstone(record: SkillRecord, write: SkillWrite): Promise<void> {
    const dead: SkillRecord = { ...record, status: "deleted" };
    const current = await this.db.current(TABLE, { key: "skill_id", columns: ["version"], orderBy: ORDER_BY, scope: scope(dead.id) });
    const version = (toNumber(current[0]?.version) ?? 0) + 1;
    const wrote = await this.db.insertUnlessExists(
      TABLE,
      {
        skill_id: dead.id, version, title: dead.name, status: "deleted", raw: rawJson(dead), write_kind: write.writeKind,
        created_at: this.now(), created_by: write.createdBy || dead.owner, workspace_gs_uri: null, skill_md_gs_uri: null, chat_json_gs_uri: null,
      },
      ROW_TYPES,
      { skill_id: { value: dead.id, type: "STRING" }, version: { value: version, type: "INT64" } },
    );
    if (!wrote) throw new HttpError(409, WRITE_CONFLICT, SKILL_WRITE_CONFLICT);
    this.invalidate();
  }

  invalidate(): void {
    this.cache = null;
  }
}

// raw is the source of truth; the other columns are denormalised copies.
function fromRow(row: Row): SkillRecord | null {
  const parsed = SkillRecord.safeParse(toJson(row.raw));
  if (parsed.success) return parsed.data;
  console.error(JSON.stringify({ at: new Date().toISOString(), table: TABLE, skill_id: row.skill_id, error: "skill_versions.raw is not a readable record" }));
  return null;
}
