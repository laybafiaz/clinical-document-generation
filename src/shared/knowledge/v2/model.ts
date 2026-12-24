import type { Schema, ToolResponse } from "./types";
export type SourceDocument = Schema<"Document">;
export type SourceSection = Schema<"Section">;
export type SourceChunk = Schema<"ReadChunk">;
export type SourceTable = ToolResponse<"table">;
export type SourcePage = ToolResponse<"page">;
export type SourceFigure = Pick<SourceChunk, "doc_id" | "chunk_id" | "text" | "page_start" | "notes">;
export interface SourceDetail {
  document: SourceDocument;
  sections: SourceSection[];
  chunks: SourceChunk[];
}
export const sourceTitle = (doc: SourceDocument) => doc.title || doc.source_id || doc.doc_id;
