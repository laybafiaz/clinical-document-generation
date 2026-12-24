import { BigQuery } from "@google-cloud/bigquery";

export type Row = Record<string, unknown>;
export type Scalar = "STRING" | "INT64" | "FLOAT64" | "BOOL" | "TIMESTAMP" | "JSON";
// A column's parameter type: a scalar, an array of scalars, or an array of
// structs (skill_versions.skill_files). Leaving a column out of `types` leaves
// it out of the INSERT, so BigQuery fills a REPEATED column with [].
export type ParamType = Scalar | { array: Scalar } | { structArray: Record<string, Scalar> };
export type Types = Record<string, ParamType>;
// The format accepted by the BigQuery client for query parameters, including
// the arrays of structs that the library accepts at runtime but omits from its
// declared QueryParamTypes.
export type BigQueryTypes = Record<string, string | string[] | Record<string, string>[]>;

export interface Bound {
  value: unknown;
  type: Scalar;
}
export interface Sort {
  column: string;
  direction?: "ASC" | "DESC";
}
export interface CurrentQuery {
  // One column, or several for tables keyed by a pair (document_id, unit_id).
  key: string | string[];
  columns: string[];
  // Column that orders versions; the newest row per key wins. skill_versions
  // orders by created_at, every other table by written_at.
  orderBy?: string;
  // Ranks versions by an integer member of a JSON column first, orderBy only
  // breaking ties (document_unit_versions: body.version, so a write that was
  // made later but carries an older version never wins). A missing or
  // non-integer member ranks lowest.
  rankBy?: { column: string; field: string };
  // Filters applied BEFORE the window. BigQuery evaluates WHERE before
  // QUALIFY, so only columns whose value never changes across the versions of
  // one key may appear here (skill_id, recipient_email, owner_email,
  // document_id). A filter on a changing column such as status would resurrect
  // older versions; apply those to the result instead.
  scope?: Record<string, Bound>;
  // A scope column matched against a set of values, with the same rule.
  within?: { column: string; values: unknown[]; type: Scalar };
  // Ordering of the current rows, applied after the window.
  sort?: Sort[];
}
export interface HistoryQuery {
  columns: string[];
  scope: Record<string, Bound>;
  sort: Sort[];
}

// The only way code talks to the system of record: append rows, read the
// current rows of a table, or read every version in a scope. No view, no
// MERGE, no UPDATE, no DELETE.
export interface Database {
  insert(table: string, row: Row, types: Types): Promise<void>;
  insertMany(table: string, rows: Row[], types: Types): Promise<void>;
  // False when a matching row already exists (the insert wrote nothing).
  insertUnlessExists(table: string, row: Row, types: Types, absent: Record<string, Bound>): Promise<boolean>;
  // False when the current row's expected column no longer matches.
  insertIfCurrent(
    table: string,
    row: Row,
    types: Types,
    key: Bound & { column: string },
    orderBy: string,
    expected: Bound & { column: string },
  ): Promise<boolean>;
  current(table: string, query: CurrentQuery): Promise<Row[]>;
  history(table: string, query: HistoryQuery): Promise<Row[]>;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export function identifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`Invalid BigQuery identifier: "${name}"`);
  return name;
}

function whereClause(scope: Record<string, Bound> | undefined): string {
  const names = Object.keys(scope ?? {});
  return names.length ? ` WHERE ${names.map((name) => `${identifier(name)} = @${identifier(name)}`).join(" AND ")}` : "";
}

function orderClause(sort: Sort[] | undefined): string {
  return sort?.length ? ` ORDER BY ${sort.map((s) => `${identifier(s.column)} ${s.direction ?? "ASC"}`).join(", ")}` : "";
}

export function currentRowsSql(table: string, query: CurrentQuery): string {
  const columns = query.columns.map(identifier).join(", ");
  const key = (Array.isArray(query.key) ? query.key : [query.key]).map(identifier).join(", ");
  const orderBy = identifier(query.orderBy ?? "written_at");
  const rank = query.rankBy
    ? `SAFE_CAST(JSON_VALUE(${identifier(query.rankBy.column)}, '$.${identifier(query.rankBy.field)}') AS INT64) DESC, `
    : "";
  let where = whereClause(query.scope);
  if (query.within) {
    const name = identifier(query.within.column);
    where += `${where ? " AND" : " WHERE"} ${name} IN UNNEST(@within_${name})`;
  }
  return `SELECT ${columns} FROM ${table}${where} QUALIFY ROW_NUMBER() OVER (PARTITION BY ${key} ORDER BY ${rank}${orderBy} DESC) = 1${orderClause(query.sort)}`;
}

export function historySql(table: string, query: HistoryQuery): string {
  return `SELECT ${query.columns.map(identifier).join(", ")} FROM ${table}${whereClause(query.scope)}${orderClause(query.sort)}`;
}

export function insertSql(table: string, columns: string[]): string {
  const names = columns.map(identifier);
  return `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((c) => `@${c}`).join(", ")})`;
}

export function insertManySql(table: string, columns: string[], count: number): string {
  const names = columns.map(identifier);
  const tuples = Array.from({ length: count }, (_, i) => `(${names.map((c) => `@${c}_${i}`).join(", ")})`);
  return `INSERT INTO ${table} (${names.join(", ")}) VALUES ${tuples.join(", ")}`;
}

// BigQuery refuses a WHERE on a SELECT without FROM, so a guarded one-row
// insert selects its parameters from a one-element array.
const ONE_ROW = "FROM UNNEST([1])";

// One row, only if no existing row matches every absent column. Two writers
// computing the same next version both try this; the second inserts 0 rows.
export function insertUnlessExistsSql(table: string, columns: string[], absent: string[]): string {
  const names = columns.map(identifier);
  const where = absent.map((column) => `${identifier(column)} = @absent_${identifier(column)}`).join(" AND ");
  return `INSERT INTO ${table} (${names.join(", ")}) SELECT ${names.map((column) => `@${column}`).join(", ")} ${ONE_ROW} WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${where})`;
}

// One row, only if the current row's order column still equals the value the
// caller read. Two overlapping downloads both bind the same written_at; the
// second inserts 0 rows instead of dropping the first audit line.
export function insertIfCurrentSql(table: string, columns: string[], key: string, orderBy: string, expected: string): string {
  const names = columns.map(identifier);
  const keyName = identifier(key);
  const orderName = identifier(orderBy);
  const expectedName = identifier(expected);
  return `INSERT INTO ${table} (${names.join(", ")}) SELECT ${names.map((column) => `@${column}`).join(", ")} ${ONE_ROW} WHERE (SELECT ${expectedName} FROM ${table} WHERE ${keyName} = @current_key QUALIFY ROW_NUMBER() OVER (PARTITION BY ${keyName} ORDER BY ${orderName} DESC) = 1) = @expected_value`;
}

// The client's own type vocabulary: a scalar name, [element] for arrays,
// {field: type} for structs, [{...}] for arrays of structs.
export function bigQueryTypes(types: Types): BigQueryTypes {
  return Object.fromEntries(
    Object.entries(types).map(([name, type]) => {
      if (typeof type === "string") return [name, type];
      if ("array" in type) return [name, [type.array]];
      return [name, [type.structArray]];
    }),
  ) as BigQueryTypes;
}

// TIMESTAMP parameters travel as BigQuery timestamps: the client encodes a
// plain string bound as TIMESTAMP as an empty value, which BigQuery reads as
// NULL. JSON columns take the serialised document (the client does not
// serialise objects itself); nulls keep their declared type through `types`
// so BigQuery can bind them.
export function bindValue(value: unknown, type: ParamType): unknown {
  if (value === undefined || value === null) return null;
  if (type === "JSON") return typeof value === "string" ? value : JSON.stringify(value);
  if (type === "TIMESTAMP") return BigQuery.timestamp(value as Date | string | number);
  if (value instanceof Date) return value.toISOString();
  return value;
}

// Rows are written in statements of at most this many rows (one job each).
export const INSERT_BATCH_ROWS = 200;

export class BigQueryDatabase implements Database {
  constructor(
    private readonly client: BigQuery,
    private readonly project: string,
    private readonly dataset: string,
    private readonly location: string,
  ) {}

  private table(name: string): string {
    return `\`${this.project}.${this.dataset}.${identifier(name)}\``;
  }

  private async run(query: string, params: Row, types: BigQueryTypes): Promise<Row[]> {
    // The library's declared QueryParamTypes omits arrays of structs, which it
    // accepts at runtime.
    const [rows] = await this.client.query({ query, params, types, location: this.location });
    return rows as Row[];
  }

  async insert(table: string, row: Row, types: Types): Promise<void> {
    const columns = Object.keys(types).map(identifier);
    const params: Row = {};
    for (const column of columns) params[column] = bindValue(row[column], types[column]);
    await this.run(insertSql(this.table(table), columns), params, bigQueryTypes(types));
  }

  async insertMany(table: string, rows: Row[], types: Types): Promise<void> {
    const columns = Object.keys(types).map(identifier);
    for (let start = 0; start < rows.length; start += INSERT_BATCH_ROWS) {
      const batch = rows.slice(start, start + INSERT_BATCH_ROWS);
      const params: Row = {};
      const paramTypes: Types = {};
      batch.forEach((row, i) => {
        for (const column of columns) {
          params[`${column}_${i}`] = bindValue(row[column], types[column]);
          paramTypes[`${column}_${i}`] = types[column];
        }
      });
      await this.run(insertManySql(this.table(table), columns, batch.length), params, bigQueryTypes(paramTypes));
    }
  }

  private async runDml(query: string, params: Row, types: BigQueryTypes): Promise<number> {
    const [job] = await this.client.createQueryJob({ query, params, types, location: this.location, useLegacySql: false });
    await job.getQueryResults();
    const metadata = job.metadata as { statistics?: { query?: { numDmlAffectedRows?: string | number } } };
    if (metadata.statistics?.query?.numDmlAffectedRows !== undefined) {
      return Number(metadata.statistics.query.numDmlAffectedRows);
    }
    const [fresh] = await job.getMetadata();
    return Number((fresh as { statistics?: { query?: { numDmlAffectedRows?: string | number } } }).statistics?.query?.numDmlAffectedRows ?? 0);
  }

  async insertUnlessExists(table: string, row: Row, types: Types, absent: Record<string, Bound>): Promise<boolean> {
    const columns = Object.keys(types).map(identifier);
    const params: Row = {};
    const paramTypes: Types = { ...types };
    for (const column of columns) params[column] = bindValue(row[column], types[column]);
    for (const [column, bound] of Object.entries(absent)) {
      const name = `absent_${identifier(column)}`;
      params[name] = bindValue(bound.value, bound.type);
      paramTypes[name] = bound.type;
    }
    return (await this.runDml(insertUnlessExistsSql(this.table(table), columns, Object.keys(absent)), params, bigQueryTypes(paramTypes))) > 0;
  }

  async insertIfCurrent(
    table: string,
    row: Row,
    types: Types,
    key: Bound & { column: string },
    orderBy: string,
    expected: Bound & { column: string },
  ): Promise<boolean> {
    const columns = Object.keys(types).map(identifier);
    const params: Row = {};
    const paramTypes: Types = { ...types };
    for (const column of columns) params[column] = bindValue(row[column], types[column]);
    params.current_key = bindValue(key.value, key.type);
    paramTypes.current_key = key.type;
    params.expected_value = bindValue(expected.value, expected.type);
    paramTypes.expected_value = expected.type;
    return (await this.runDml(insertIfCurrentSql(this.table(table), columns, key.column, orderBy, expected.column), params, bigQueryTypes(paramTypes))) > 0;
  }

  private bound(scope: Record<string, Bound> | undefined): { params: Row; types: BigQueryTypes } {
    const params: Row = {};
    const types: Types = {};
    for (const [name, bound] of Object.entries(scope ?? {})) {
      params[identifier(name)] = bindValue(bound.value, bound.type);
      types[name] = bound.type;
    }
    return { params, types: bigQueryTypes(types) };
  }

  async current(table: string, query: CurrentQuery): Promise<Row[]> {
    const { params, types } = this.bound(query.scope);
    if (query.within) {
      const name = `within_${identifier(query.within.column)}`;
      params[name] = query.within.values.map((value) => bindValue(value, query.within!.type));
      types[name] = [query.within.type];
    }
    return this.run(currentRowsSql(this.table(table), query), params, types);
  }

  async history(table: string, query: HistoryQuery): Promise<Row[]> {
    const { params, types } = this.bound(query.scope);
    return this.run(historySql(this.table(table), query), params, types);
  }
}
