import type { Database, Types } from "../data/bigquery";
import { toDate, toText } from "../data/values";
import { normalizeEmail } from "../../shared/email";

export interface SkillSession {
  id: string;
  ownerEmail: string;
  skillId: string;
  // active | paused | completed; deleted rows are tombstones.
  status: string;
  summary: string;
  createdAt: Date;
  lastActiveAt: Date;
}

const TABLE = "skill_sessions_versions";
const TYPES: Types = {
  id: "STRING", owner_email: "STRING", skill_id: "STRING", status: "STRING", summary: "STRING",
  created_at: "TIMESTAMP", last_active_at: "TIMESTAMP", written_at: "TIMESTAMP",
};
const COLUMNS = Object.keys(TYPES);

// Append-only; the current session is the newest row per id. owner_email
// never changes across a session's versions, so it is a valid pre-window scope.
export class SessionsStore {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async listFor(ownerEmail: string): Promise<SkillSession[]> {
    const rows = await this.db.current(TABLE, {
      key: "id",
      columns: COLUMNS,
      scope: { owner_email: { value: normalizeEmail(ownerEmail), type: "STRING" } },
      sort: [{ column: "last_active_at", direction: "DESC" }],
    });
    return rows.map(fromRow).filter((session) => session.status !== "deleted");
  }

  async get(id: string): Promise<SkillSession | undefined> {
    const rows = await this.db.current(TABLE, { key: "id", columns: COLUMNS, scope: { id: { value: id, type: "STRING" } } });
    const session = rows[0] ? fromRow(rows[0]) : undefined;
    return session && session.status !== "deleted" ? session : undefined;
  }

  async append(session: SkillSession): Promise<void> {
    await this.db.insert(
      TABLE,
      {
        id: session.id,
        owner_email: normalizeEmail(session.ownerEmail),
        skill_id: session.skillId,
        status: session.status,
        summary: session.summary,
        created_at: session.createdAt,
        last_active_at: session.lastActiveAt,
        written_at: this.now(),
      },
      TYPES,
    );
  }
}

function fromRow(row: Record<string, unknown>): SkillSession {
  return {
    id: toText(row.id),
    ownerEmail: normalizeEmail(toText(row.owner_email)),
    skillId: toText(row.skill_id),
    status: toText(row.status) || "active",
    summary: toText(row.summary),
    createdAt: toDate(row.created_at) ?? new Date(0),
    lastActiveAt: toDate(row.last_active_at) ?? new Date(0),
  };
}
