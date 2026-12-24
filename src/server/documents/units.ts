import type { Citation, Unit, UnitStatus } from "@/lib/types";
import type { Database, Row, Types } from "../data/bigquery";
import { toJson, toText } from "../data/values";

const TABLE = "document_unit_versions";
const COLUMNS = ["document_id", "unit_id", "section_id", "status", "body"];
const TYPES: Types = {
  document_id: "STRING",
  unit_id: "STRING",
  section_id: "STRING",
  status: "STRING",
  body: "JSON",
  written_at: "TIMESTAMP",
};

const STATUSES: ReadonlySet<string> = new Set<UnitStatus>([
  "PENDING",
  "FILLED_CITED",
  "NEEDS_AUTHOR",
  "NEEDS_VALIDATION",
  "OVERRIDDEN",
  "APPROVED",
]);

// The canvas keeps a document's sections in memory; this is where they outlive the process. Every change to a
// unit appends a row, and a document rebuilt after a restart takes the latest row of each of its units: the highest
// `version`, and the latest write within a version (a decision's note changes a unit without a new version).
export class UnitsStore {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date,
  ) {}

  async record(units: readonly Unit[]): Promise<void> {
    if (!units.length) return;
    const when = this.now();
    const rows = units.map((unit) => ({
      document_id: unit.docId,
      unit_id: unit.id,
      section_id: unit.sectionId,
      status: unit.status,
      body: JSON.stringify(unit),
      written_at: when,
    }));
    await this.db.insertMany(TABLE, rows, TYPES);
  }

  // The latest version of each unit of one document, of the documents named, or of every document when no id is
  // given.
  async current(documentIds?: string | readonly string[]): Promise<Unit[]> {
    if (Array.isArray(documentIds) && !documentIds.length) return [];
    const rows = await this.db.current(TABLE, {
      key: ["document_id", "unit_id"],
      columns: COLUMNS,
      rankBy: { column: "body", field: "version" },
      ...(typeof documentIds === "string"
        ? { scope: { document_id: { value: documentIds, type: "STRING" as const } } }
        : documentIds
          ? { within: { column: "document_id", values: [...documentIds], type: "STRING" as const } }
          : {}),
    });
    return rows.flatMap((row) => {
      const unit = fromRow(row);
      return unit ? [unit] : [];
    });
  }
}

// A failed write leaves the canvas working; only a restart before the next write would lose the unit, so it is
// logged rather than shown to the author.
export async function saveUnits(store: UnitsStore, units: readonly Unit[]): Promise<void> {
  try {
    await store.record(units);
  } catch (err) {
    console.error(
      JSON.stringify({
        at: "documents.units.record",
        documentId: units[0]?.docId,
        count: units.length,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}

// A row whose body does not belong to its own document and unit is skipped, so a unit can never land on another
// document.
function fromRow(row: Row): Unit | null {
  const body = toJson<Record<string, unknown>>(row.body);
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const documentId = toText(row.document_id);
  const unitId = toText(row.unit_id);
  const sectionId = toText(body.sectionId);
  const status = toText(body.status);
  if (
    !documentId ||
    !sectionId ||
    body.docId !== documentId ||
    body.id !== unitId ||
    unitId !== `${documentId}:${sectionId}`
  )
    return null;
  if (!STATUSES.has(status)) return null;
  return {
    ...(body as Partial<Unit>),
    id: unitId,
    docId: documentId,
    sectionId,
    heading: toText(body.heading),
    contentMd: toText(body.contentMd),
    citations: citations(body.citations),
    confidence: typeof body.confidence === "number" ? body.confidence : 0,
    status: status as UnitStatus,
    modelId: toText(body.modelId),
    skillRev: toText(body.skillRev),
    version: typeof body.version === "number" ? body.version : 0,
    updatedAt: toText(body.updatedAt),
  };
}

function citations(raw: unknown): Citation[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is Citation =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as Citation).sourceId === "string" &&
      typeof (item as Citation).locator === "string",
  );
}
