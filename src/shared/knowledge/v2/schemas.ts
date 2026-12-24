import { z } from "zod";
import type { Schema, ToolRequest, ToolResponse } from "./types";
const Id = z.string().min(1).max(256).regex(new RegExp("\\S"));
const JsonValue: z.ZodType<Schema<"JsonValue">> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(JsonValue), z.record(z.string(), JsonValue)]),
);
const VersionRequest = z.object({}).strict();
const VersionResponse = z
  .object({
    contract: z.literal("search-contract-2"),
    tools: z
      .array(
        z.union([
          z.literal("version"),
          z.literal("documents"),
          z.literal("search"),
          z.literal("read"),
          z.literal("table"),
          z.literal("page"),
          z.literal("check"),
          z.literal("answer"),
          z.literal("feedback"),
          z.literal("reviews"),
          z.literal("suggestions"),
        ]),
      )
      .refine((v) => new Set(v).size === v.length, "Repeated values"),
    dataset: Id,
    model: z.union([z.string(), z.null()]),
    git_sha: z.string(),
  })
  .strict();
const DocumentsRequest = z
  .object({
    doc_ids: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    collections: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    document_types: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    intake: z
      .array(z.union([z.literal("native"), z.literal("mixed"), z.literal("scanned")]))
      .max(3)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
  })
  .strict();
const Document = z
  .object({
    doc_id: Id,
    source_id: z.union([z.string(), z.null()]),
    revision: z.union([z.string(), z.null()]),
    title: z.union([z.string(), z.null()]),
    filename: z.union([z.string(), z.null()]),
    document_type: z.union([z.string(), z.null()]),
    collection: z.union([z.string(), z.null()]),
    parser: z.union([z.string(), z.null()]),
    page_count: z.number().int().min(0),
    section_count: z.number().int().min(0),
    table_count: z.number().int().min(0),
    figure_count: z.number().int().min(0),
    chunk_count: z.number().int().min(0),
    tables_flagged: z.number().int().min(0),
    intake: z.union([z.literal("native"), z.literal("mixed"), z.literal("scanned")]),
    status: z.union([z.literal("loaded"), z.literal("parked")]),
    tags: z.record(z.string(), JsonValue),
  })
  .strict();
const DocumentsResponse = z.object({ documents: z.array(Document) }).strict();
const SearchRequest = z
  .object({
    doc_ids: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    collections: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    document_types: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    intake: z
      .array(z.union([z.literal("native"), z.literal("mixed"), z.literal("scanned")]))
      .max(3)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    query: z.string().min(1).max(16000).regex(new RegExp("\\S")),
    k: z.number().int().min(1).max(50).optional(),
    mode: z.union([z.literal("hybrid"), z.literal("keyword"), z.literal("vector")]).optional(),
    kinds: z
      .array(z.union([z.literal("section"), z.literal("table"), z.literal("figure")]))
      .max(3)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
  })
  .strict();
const Hit = z
  .object({
    chunk_id: Id,
    doc_id: Id,
    source_id: z.union([z.string(), z.null()]),
    revision: z.union([z.string(), z.null()]),
    section_id: z.union([z.string(), z.null()]),
    table_id: z.union([z.string(), z.null()]),
    section_path: z.array(z.string()),
    kind: z.union([z.literal("section"), z.literal("table"), z.literal("figure")]),
    page_start: z.number().int().min(1),
    page_end: z.number().int().min(1),
    text: z.string(),
    score: z.union([z.number(), z.null()]),
    keyword_rank: z.union([z.number().int().min(1), z.null()]),
    vector_rank: z.union([z.number().int().min(1), z.null()]),
  })
  .strict();
const SearchResponse = z.object({ hits: z.array(Hit), latency_ms: z.number().int().min(0) }).strict();
const ReadRequest = z
  .object({
    doc_id: Id,
    section_id: Id.optional(),
    section_path: z
      .array(z.string().min(1).regex(new RegExp("\\S")))
      .min(1)
      .optional(),
    chunk_ids: z
      .array(Id)
      .min(1)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    pages: z.array(z.number().int().min(1)).min(2).max(2).optional(),
  })
  .strict()
  .refine(
    (v) =>
      [v.section_id, v.section_path, v.chunk_ids, v.pages].filter((x) => x !== undefined).length === 1 &&
      (!v.pages || v.pages[0] <= v.pages[1]),
    "Select exactly one ordered read scope",
  );
const Section = z
  .object({
    section_id: Id,
    doc_id: Id,
    parent_id: z.union([z.string(), z.null()]),
    path: z.array(z.string()),
    title: z.string(),
    text: z.string(),
    html: z.string(),
    page_start: z.number().int().min(1),
    page_end: z.number().int().min(1),
  })
  .strict();
const ReadChunk = z
  .object({
    chunk_id: Id,
    doc_id: Id,
    source_id: z.union([z.string(), z.null()]),
    revision: z.union([z.string(), z.null()]),
    section_id: z.union([z.string(), z.null()]),
    table_id: z.union([z.string(), z.null()]),
    section_path: z.array(z.string()),
    kind: z.union([z.literal("section"), z.literal("table"), z.literal("figure")]),
    page_start: z.number().int().min(1),
    page_end: z.number().int().min(1),
    text: z.string(),
    score: z.union([z.number(), z.null()]),
    html: z.union([z.string(), z.null()]),
    check_status: z.union([z.string(), z.null()]),
    notes: z.union([z.record(z.string(), JsonValue), z.null()]),
  })
  .strict();
const ReadResponse = z
  .object({
    doc_id: Id,
    section: z.union([Section, z.null()]),
    children: z.array(Section),
    sections: z.array(Section.omit({ doc_id: true, text: true, html: true })).optional(),
    chunks: z.array(ReadChunk),
    text: z.string(),
    html: z.string(),
  })
  .strict();
const TableRequest = z.object({ table_id: Id }).strict();
const TableResponse = z
  .object({
    table_id: Id,
    doc_id: Id,
    section_id: z.union([z.string(), z.null()]),
    title: z.union([z.string(), z.null()]),
    reason_code: z.union([z.string(), z.null()]),
    reason: z.union([z.string(), z.null()]),
    continued_from: z.union([z.string(), z.null()]),
    html: z.string(),
    text: z.string(),
    page_start: z.number().int().min(1),
    page_end: z.number().int().min(1),
    check_status: z.union([z.literal("verified"), z.literal("flagged")]),
    row_count: z.union([z.number().int().min(0), z.null()]),
    col_count: z.union([z.number().int().min(0), z.null()]),
    numbers_total: z.union([z.number().int().min(0), z.null()]),
    numbers_found: z.union([z.number().int().min(0), z.null()]),
    missing: z.array(z.string()),
  })
  .strict();
const PageRequest = z
  .object({ doc_id: Id, page: z.number().int().min(1).max(100000), passage: z.string().max(16000).optional() })
  .strict();
const Box = z.array(z.number().min(0)).min(4).max(4);
const PageResponse = z
  .object({
    doc_id: Id,
    page: z.number().int().min(1),
    width_pt: z.number().gt(0),
    height_pt: z.number().gt(0),
    image_url: z.string().min(1).regex(new RegExp("^/page/")),
    boxes: z.array(Box),
    matched: z.number().min(0).max(1),
  })
  .strict();
const CheckRequest = z
  .object({ text: z.string().max(16000), doc_id: Id, page: z.number().int().min(1).max(100000) })
  .strict();
const NumberCheck = z
  .object({
    token: z.string(),
    verdict: z.union([z.literal("printed"), z.literal("lost_sign"), z.literal("not_found")]),
    found: z.boolean(),
    reason: z.union([z.string(), z.null()]),
  })
  .strict();
const CheckResponse = z
  .object({ doc_id: Id, page: z.number().int().min(1), ok: z.boolean(), numbers: z.array(NumberCheck) })
  .strict();
const AnswerRequest = z
  .object({
    question: z.string().min(1).max(16000).regex(new RegExp("\\S")),
    doc_ids: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    collections: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    document_types: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    intake: z
      .array(z.union([z.literal("native"), z.literal("mixed"), z.literal("scanned")]))
      .max(3)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    conversation_id: Id.optional(),
    user: z.string().max(320).regex(new RegExp("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")).optional(),
  })
  .strict();
const Citation = z
  .object({
    n: z.number().int().min(1),
    chunk_id: Id,
    doc_id: Id,
    source_id: z.union([z.string(), z.null()]),
    revision: z.union([z.string(), z.null()]),
    section_id: z.union([z.string(), z.null()]),
    table_id: z.union([z.string(), z.null()]),
    page: z.number().int().min(1),
    passage: z.string(),
    checks: z.array(NumberCheck),
    ok: z.boolean(),
  })
  .strict();
const RetrievedChunk = z.object({ chunk_id: Id, doc_id: Id, score: z.union([z.number(), z.null()]) }).strict();
const AnswerResponse = z
  .object({
    answer: z.string(),
    status: z.union([
      z.literal("supported"),
      z.literal("partial"),
      z.literal("unverified"),
      z.literal("nothing_found"),
    ]),
    citations: z.array(Citation),
    retrieved: z.array(RetrievedChunk),
    model: z.union([z.string(), z.null()]),
    latency_ms: z.number().int().min(0),
    message_id: Id,
    conversation_id: Id,
  })
  .strict();
const FeedbackRequest = z
  .object({
    target: z.object({ kind: z.union([z.literal("chunk"), z.literal("table"), z.literal("answer")]), id: Id }).strict(),
    vote: z.union([z.literal(-1), z.literal(1)]),
    comment: z.string().max(2000).optional(),
    user: z.string().max(320).regex(new RegExp("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")).optional(),
  })
  .strict();
const FeedbackResponse = z.object({ feedback_id: z.string().regex(new RegExp("^[0-9a-f]{64}$")) }).strict();
const Error = z
  .object({
    code: z.union([
      z.literal("bad_request"),
      z.literal("forbidden"),
      z.literal("not_found"),
      z.literal("request_too_large"),
      z.literal("unsupported_media_type"),
      z.literal("internal"),
      z.literal("unavailable"),
    ]),
    message: z.string(),
    field: z.union([z.string(), z.null()]),
  })
  .strict();
const ErrorResponse = z.object({ error: Error }).strict();
const ReviewsRequest = z
  .object({
    doc_ids: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    collections: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    document_types: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
    intake: z
      .array(z.union([z.literal("native"), z.literal("mixed"), z.literal("scanned")]))
      .max(3)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
  })
  .strict();
const ReviewState = z
  .object({
    state: z.union([z.literal("not_reviewed"), z.literal("confirmed"), z.literal("problem_reported")]),
    user: z.union([z.string(), z.null()]),
    at: z.union([z.string(), z.null()]),
  })
  .strict();
const FlaggedTable = z
  .object({
    table_id: Id,
    doc_id: Id,
    source_id: z.union([z.string(), z.null()]),
    title: z.union([z.string(), z.null()]),
    reason_code: z.union([z.string(), z.null()]),
    reason: z.union([z.string(), z.null()]),
    page_start: z.number().int().min(1),
    page_end: z.number().int().min(1),
    review: z.union([ReviewState, z.null()]),
  })
  .strict();
const ReviewFeedback = z
  .object({
    target: z.object({ kind: z.union([z.literal("chunk"), z.literal("table"), z.literal("answer")]), id: Id }).strict(),
    doc_id: z.union([z.string(), z.null()]),
    vote: z.union([z.literal(-1), z.literal(1)]),
    comment: z.union([z.string(), z.null()]),
    user: z.union([z.string(), z.null()]),
    at: z.string(),
  })
  .strict();
const ReviewsResponse = z
  .object({ flagged: z.array(FlaggedTable), feedback: z.array(ReviewFeedback).max(500) })
  .strict();
const SuggestionsRequest = z
  .object({
    doc_ids: z
      .array(Id)
      .max(1000)
      .refine((v) => new Set(v).size === v.length, "Repeated values")
      .optional(),
  })
  .strict();
const SuggestedQuestion = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    group: z.string().min(1).max(60).regex(/\S/),
    question: z.string().min(1).max(300).regex(/\S/),
    source_ids: z.array(z.string().min(1).regex(/\S/)).min(1).max(20),
    origin: z.enum(["curated", "outline"]).optional(),
  })
  .strict();
const SuggestionsResponse = z.object({ questions: z.array(SuggestedQuestion).max(528) }).strict();
export const requestSchemas = {
  version: VersionRequest,
  documents: DocumentsRequest,
  search: SearchRequest,
  read: ReadRequest,
  table: TableRequest,
  page: PageRequest,
  check: CheckRequest,
  answer: AnswerRequest,
  feedback: FeedbackRequest,
  reviews: ReviewsRequest,
  suggestions: SuggestionsRequest,
} satisfies { [T in keyof typeof responseSchemas]: z.ZodType<ToolRequest<T>> };
export const responseSchemas = {
  version: VersionResponse,
  documents: DocumentsResponse,
  search: SearchResponse,
  read: ReadResponse,
  table: TableResponse,
  page: PageResponse,
  check: CheckResponse,
  answer: AnswerResponse,
  feedback: FeedbackResponse,
  reviews: ReviewsResponse,
  suggestions: SuggestionsResponse,
} satisfies {
  [
    T in
      | "version"
      | "documents"
      | "search"
      | "read"
      | "table"
      | "page"
      | "check"
      | "answer"
      | "feedback"
      | "reviews"
      | "suggestions"
  ]: z.ZodType<ToolResponse<T>>;
};
export const errorSchema = ErrorResponse;
