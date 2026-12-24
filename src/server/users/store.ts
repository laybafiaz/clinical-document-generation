import type { Database, Row, Scalar } from "../data/bigquery";
import { toDate } from "../data/values";
import { normalizeEmail } from "../../shared/email";
import { canonicalPersona, type Persona } from "../auth/rbac";

export type UserStatus = "active" | "inactive" | "pending";

export interface User {
  email: string;
  name: string;
  // "" while a first sign-in waits for an administrator to assign a role.
  persona: Persona | "";
  role: string;
  initials: string;
  status: UserStatus;
  // PingOne subject, kept for rows written before the provider was removed.
  sub: string;
}

const TABLE = "users_versions";
const TYPES: Record<string, Scalar> = {
  email: "STRING", name: "STRING", persona: "STRING", role: "STRING", initials: "STRING",
  status: "STRING", sub: "STRING", written_at: "TIMESTAMP", written_by: "STRING",
};
const COLUMNS = Object.keys(TYPES);

// users_versions is append-only; the current roster is the newest row per
// e-mail. Rows may have been written with any casing, so the newest-per-key
// rule is applied again here on the normalised e-mail. The roster is cached
// for ttlMs; once stale it is served while one refresh runs, and a failed
// refresh keeps the last good roster until the next interval.
export class UsersStore {
  private cache: { at: number; users: User[] } | null = null;
  private refreshing: Promise<User[]> | null = null;
  // Bumped by invalidate() so a refresh that started before a write does not
  // reinstate the rows it read.
  private generation = 0;

  constructor(
    private readonly db: Database,
    private readonly ttlMs = 15_000,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(): Promise<User[]> {
    const at = this.now().getTime();
    if (this.cache && at - this.cache.at < this.ttlMs) return this.cache.users;
    const refresh = this.refresh(at);
    if (!this.cache) return refresh;
    refresh.catch(() => undefined);
    return this.cache.users;
  }

  async get(email: string): Promise<User | undefined> {
    const key = normalizeEmail(email);
    return (await this.list()).find((user) => user.email === key);
  }

  async append(user: User, writtenBy: string): Promise<void> {
    const email = normalizeEmail(user.email);
    await this.db.insert(TABLE, { ...user, email, written_at: this.now(), written_by: normalizeEmail(writtenBy) || email }, TYPES);
    this.invalidate();
  }

  invalidate(): void {
    this.cache = null;
    this.generation += 1;
  }

  private refresh(at: number): Promise<User[]> {
    if (!this.refreshing) {
      const generation = this.generation;
      this.refreshing = this.load()
        .then((users) => {
          if (generation === this.generation) this.cache = { at, users };
          return users;
        })
        .catch((error: unknown) => {
          if (this.cache) this.cache = { at, users: this.cache.users };
          console.error(JSON.stringify({ at: new Date().toISOString(), table: TABLE, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }));
          throw error;
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  private async load(): Promise<User[]> {
    const rows = await this.db.current(TABLE, { key: "email", columns: COLUMNS });
    const newest = new Map<string, { row: Row; time: number }>();
    for (const row of rows) {
      const email = normalizeEmail(String(row.email ?? ""));
      const time = toDate(row.written_at)?.getTime() ?? 0;
      const previous = newest.get(email);
      if (!previous || time >= previous.time) newest.set(email, { row, time });
    }
    return [...newest.values()].map(({ row }) => fromRow(row));
  }
}

function fromRow(row: Row): User {
  const status = String(row.status ?? "active") as UserStatus;
  const rawPersona = String(row.persona ?? "");
  return {
    email: normalizeEmail(String(row.email ?? "")),
    name: String(row.name ?? ""),
    persona: (canonicalPersona(rawPersona) ?? rawPersona) as Persona | "",
    role: String(row.role ?? ""),
    initials: String(row.initials ?? ""),
    status: status === "inactive" || status === "pending" ? status : "active",
    sub: String(row.sub ?? ""),
  };
}
