// BigQuery returns TIMESTAMP columns as objects with a string `value`
// (BigQueryTimestamp), INT64 as numbers (or {value} when wrapped), JSON
// columns as strings; the in-memory database keeps what was inserted; JSON
// fixtures carry ISO strings. Everything that reads a column goes through here.
export function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "object" && "value" in value && typeof (value as { value: unknown }).value === "string") {
    return toDate((value as { value: string }).value);
  }
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "object" && "value" in value) return toNumber((value as { value: unknown }).value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// A JSON column (or a STRING column holding JSON): parsed when it arrives as
// text, passed through when the client already parsed it. Invalid text is null.
export function toJson<T = unknown>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export function toText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}
