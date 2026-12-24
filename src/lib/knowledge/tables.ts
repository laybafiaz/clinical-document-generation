import type { SourceChunk, SourceTable } from "@/shared/knowledge/v2/model";
export const tableTitle = (table: SourceTable | SourceChunk): string =>
  "title" in table
    ? table.title || `Table on page ${table.page_start}`
    : typeof table.notes?.title === "string"
      ? table.notes.title
      : `Table on page ${table.page_start}`;
