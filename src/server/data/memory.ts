import type { Bound, CurrentQuery, Database, HistoryQuery, Row, Sort, Types } from "./bigquery";
import { toDate } from "./values";

// Same contract as BigQueryDatabase, in process memory: local development
// without credentials and every store test. Rows are kept in insertion
// order; `current` applies the same last-write-wins rule as the SQL, and on a
// tie the later-inserted row wins (the SQL has no tie-breaker either).
export class MemoryDatabase implements Database {
  readonly rows = new Map<string, Row[]>();

  async insert(table: string, row: Row, types: Types): Promise<void> {
    await this.insertMany(table, [row], types);
  }

  async insertMany(table: string, rows: Row[], types: Types): Promise<void> {
    const kept = this.rows.get(table) ?? [];
    for (const row of rows) {
      const copy: Row = {};
      for (const column of Object.keys(types)) copy[column] = row[column] ?? null;
      kept.push(copy);
    }
    this.rows.set(table, kept);
  }

  async insertUnlessExists(table: string, row: Row, types: Types, absent: Record<string, Bound>): Promise<boolean> {
    if (inScope(this.rows.get(table) ?? [], absent).length > 0) return false;
    await this.insert(table, row, types);
    return true;
  }

  async insertIfCurrent(
    table: string,
    row: Row,
    types: Types,
    key: Bound & { column: string },
    orderBy: string,
    expected: Bound & { column: string },
  ): Promise<boolean> {
    const scoped = (this.rows.get(table) ?? []).filter((item) => same(item[key.column], key.value));
    let latest: Row | undefined;
    for (const item of scoped) {
      const time = toDate(item[orderBy])?.getTime() ?? 0;
      const previousTime = latest ? (toDate(latest[orderBy])?.getTime() ?? 0) : -1;
      if (!latest || time >= previousTime) latest = item;
    }
    if (!latest || toDate(latest[expected.column])?.getTime() !== toDate(expected.value)?.getTime()) return false;
    await this.insert(table, row, types);
    return true;
  }

  async current(table: string, query: CurrentQuery): Promise<Row[]> {
    const orderBy = query.orderBy ?? "written_at";
    const keys = Array.isArray(query.key) ? query.key : [query.key];
    const latest = new Map<string, Row>();
    const within = query.within;
    const rows = inScope(this.rows.get(table) ?? [], query.scope).filter(
      (row) => !within || within.values.some((value) => same(row[within.column], value)),
    );
    for (const row of rows) {
      const key = JSON.stringify(keys.map((k) => row[k] ?? null));
      const previous = latest.get(key);
      if (previous && query.rankBy) {
        const rank = rankOf(row, query.rankBy);
        const previousRank = rankOf(previous, query.rankBy);
        if (rank !== previousRank) {
          if (rank > previousRank) latest.set(key, row);
          continue;
        }
      }
      const time = toDate(row[orderBy])?.getTime() ?? 0;
      const previousTime = previous ? (toDate(previous[orderBy])?.getTime() ?? 0) : -1;
      if (!previous || time >= previousTime) latest.set(key, row);
    }
    return sorted([...latest.values()], query.sort).map((row) => project(row, query.columns));
  }

  async history(table: string, query: HistoryQuery): Promise<Row[]> {
    return sorted(inScope(this.rows.get(table) ?? [], query.scope), query.sort).map((row) => project(row, query.columns));
  }
}

// The SQL's SAFE_CAST(JSON_VALUE(column, '$.field') AS INT64): an integer, or lowest when missing or not one.
function rankOf(row: Row, rankBy: NonNullable<CurrentQuery["rankBy"]>): number {
  const raw = row[rankBy.column];
  let body: unknown = raw;
  if (typeof raw === "string") {
    try {
      body = JSON.parse(raw);
    } catch {
      return Number.NEGATIVE_INFINITY;
    }
  }
  const value = body && typeof body === "object" ? (body as Record<string, unknown>)[rankBy.field] : undefined;
  return typeof value === "number" && Number.isInteger(value) ? value : Number.NEGATIVE_INFINITY;
}

function inScope(rows: Row[], scope: CurrentQuery["scope"]): Row[] {
  const entries = Object.entries(scope ?? {});
  return rows.filter((row) => entries.every(([column, bound]) => same(row[column], bound.value)));
}

function same(a: unknown, b: unknown): boolean {
  const da = toDate(a);
  const db = toDate(b);
  if (a instanceof Date || b instanceof Date) return da?.getTime() === db?.getTime();
  return a === b;
}

function sorted(rows: Row[], sort: Sort[] | undefined): Row[] {
  if (!sort?.length) return rows;
  return [...rows].sort((a, b) => {
    for (const { column, direction } of sort) {
      const order = compare(a[column], b[column]);
      if (order !== 0) return direction === "DESC" ? -order : order;
    }
    return 0;
  });
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (a instanceof Date || b instanceof Date) return (toDate(a)?.getTime() ?? 0) - (toDate(b)?.getTime() ?? 0);
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function project(row: Row, columns: string[]): Row {
  return Object.fromEntries(columns.map((c) => [c, row[c] ?? null]));
}
