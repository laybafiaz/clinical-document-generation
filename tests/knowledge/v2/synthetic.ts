import { deflateSync } from "node:zlib";
import type { ToolRequest, ToolResponse, Schema } from "@/shared/knowledge/v2/types";
export const synthetic = {
  versionRequest: () => ({}) satisfies ToolRequest<"version">,
  versionReply: () =>
    ({
      contract: "search-contract-2",
      tools: [
        "version",
        "documents",
        "search",
        "read",
        "table",
        "page",
        "check",
        "answer",
        "feedback",
        "reviews",
        "suggestions",
      ],
      dataset: "synthetic-a",
      model: null,
      git_sha: "synthetic-a",
    }) satisfies ToolResponse<"version">,
  suggestionsRequest: () => ({}) satisfies ToolRequest<"suggestions">,
  suggestionsReply: () =>
    ({
      questions: [
        {
          id: "synthetic-overview",
          group: "Overview",
          question: "What does this synthetic source describe?",
          source_ids: ["TEST-001"],
        },
      ],
    }) satisfies ToolResponse<"suggestions">,
  documentsRequest: () => ({}) satisfies ToolRequest<"documents">,
  documentsReply: () =>
    ({
      documents: [
        {
          doc_id: "synthetic-a",
          source_id: "TEST-001",
          revision: "1",
          title: "Synthetic source",
          filename: "synthetic.pdf",
          document_type: "report",
          collection: "DEMO",
          parser: null,
          page_count: 2,
          section_count: 1,
          table_count: 0,
          figure_count: 0,
          chunk_count: 1,
          tables_flagged: 0,
          intake: "native",
          status: "loaded",
          tags: {},
        },
      ],
    }) satisfies ToolResponse<"documents">,
  searchRequest: () => ({ query: "synthetic-a" }) satisfies ToolRequest<"search">,
  searchReply: () =>
    ({
      hits: [
        {
          chunk_id: "chunk-a",
          doc_id: "synthetic-a",
          source_id: "TEST-001",
          revision: null,
          section_id: "section-a",
          table_id: null,
          section_path: ["1"],
          kind: "section",
          page_start: 1,
          page_end: 2,
          text: "Samples were measured.",
          score: 0.016,
          keyword_rank: null,
          vector_rank: null,
        },
      ],
      latency_ms: 1,
    }) satisfies ToolResponse<"search">,
  readRequest: () => ({ doc_id: "synthetic-a", pages: [1, 2] }) satisfies ToolRequest<"read">,
  readReply: () =>
    ({
      doc_id: "synthetic-a",
      section: {
        section_id: "section-a",
        doc_id: "synthetic-a",
        parent_id: null,
        path: ["1"],
        title: "Summary",
        text: "Samples were measured.",
        html: "<p>Samples were measured.</p>",
        page_start: 1,
        page_end: 2,
      },
      children: [],
      chunks: [
        {
          chunk_id: "chunk-a",
          doc_id: "synthetic-a",
          source_id: "TEST-001",
          revision: null,
          section_id: "section-a",
          table_id: null,
          section_path: ["1"],
          kind: "section",
          page_start: 1,
          page_end: 2,
          text: "Samples were measured.",
          score: null,
          html: "<p>Samples were measured.</p>",
          check_status: null,
          notes: null,
        },
      ],
      text: "Samples were measured.",
      html: "<p>Samples were measured.</p>",
    }) satisfies ToolResponse<"read">,
  tableRequest: () => ({ table_id: "synthetic-a" }) satisfies ToolRequest<"table">,
  tableReply: () =>
    ({
      table_id: "synthetic-a",
      doc_id: "synthetic-a",
      section_id: null,
      title: null,
      reason_code: null,
      reason: null,
      continued_from: null,
      html: "synthetic-a",
      text: "synthetic-a",
      page_start: 1,
      page_end: 1,
      check_status: "verified",
      row_count: null,
      col_count: null,
      numbers_total: null,
      numbers_found: null,
      missing: [],
    }) satisfies ToolResponse<"table">,
  pageRequest: () => ({ doc_id: "synthetic-a", page: 1 }) satisfies ToolRequest<"page">,
  pageReply: () =>
    ({
      doc_id: "synthetic-a",
      page: 1,
      width_pt: 600,
      height_pt: 800,
      image_url: "/page/synthetic-a/1.png",
      boxes: [[60, 80, 120, 160]],
      matched: 1,
    }) satisfies ToolResponse<"page">,
  checkRequest: () => ({ text: "synthetic-a", doc_id: "synthetic-a", page: 1 }) satisfies ToolRequest<"check">,
  checkReply: () => ({ doc_id: "synthetic-a", page: 1, ok: true, numbers: [] }) satisfies ToolResponse<"check">,
  answerRequest: () => ({ question: "synthetic-a" }) satisfies ToolRequest<"answer">,
  answerReply: () =>
    ({
      answer: "synthetic-a",
      status: "supported",
      citations: [],
      retrieved: [],
      model: null,
      latency_ms: 1,
      message_id: "synthetic-a",
      conversation_id: "synthetic-a",
    }) satisfies ToolResponse<"answer">,
  feedbackRequest: () => ({ target: { kind: "chunk", id: "synthetic-a" }, vote: 1 }) satisfies ToolRequest<"feedback">,
  feedbackReply: () =>
    ({
      feedback_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }) satisfies ToolResponse<"feedback">,
  reviewsRequest: () => ({}) satisfies ToolRequest<"reviews">,
  reviewsReply: () => ({ flagged: [], feedback: [] }) satisfies ToolResponse<"reviews">,
};
export const source = synthetic.documentsReply().documents[0] satisfies Schema<"Document">;

export function browserDocument() {
  return { ...source, chunk_count: 2, table_count: 1, tables_flagged: 1 };
}
export function browserTable() {
  return {
    ...synthetic.tableReply(),
    table_id: "table-a",
    title: "Synthetic values",
    reason_code: "missing_values",
    reason: "One printed value needs review.",
    check_status: "flagged" as const,
    html: "<table><tr><th>Sample</th><th>Value</th></tr><tr><td>A</td><td>10</td></tr></table>",
    text: "Sample Value A 10",
    numbers_total: 1,
    numbers_found: 0,
    missing: ["10"],
    row_count: 2,
    col_count: 2,
  };
}
export function browserRead() {
  const table = browserTable();
  const base = synthetic.readReply();
  return {
    ...base,
    chunks: [
      ...base.chunks,
      {
        ...base.chunks[0],
        chunk_id: "table-chunk-a",
        table_id: table.table_id,
        kind: "table" as const,
        html: table.html,
        text: table.text,
        check_status: "flagged" as const,
        page_end: 1,
        notes: { title: table.title, reason: table.reason },
      },
    ],
  };
}
export function browserAnswer() {
  return {
    ...synthetic.answerReply(),
    answer: "Samples were measured [1].",
    citations: [
      {
        n: 1,
        chunk_id: "chunk-a",
        doc_id: "synthetic-a",
        source_id: "TEST-001",
        revision: "1",
        section_id: "section-a",
        table_id: null,
        page: 1,
        passage: "Samples were measured.",
        ok: true,
        checks: [],
      },
    ],
  };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const tag = Buffer.from(type, "ascii");
  let crc = 0xffffffff;
  for (const byte of Buffer.concat([tag, data])) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4),
    checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, tag, data, checksum]);
}
export function syntheticPageImage(): Uint8Array<ArrayBuffer> {
  const width = 600,
    height = 800;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  // Grayscale, unfiltered white rows; no committed image payload.
  const rows = Buffer.alloc((width + 1) * height, 255);
  for (let row = 0; row < height; row++) rows[row * (width + 1)] = 0;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      pngChunk("IHDR", header),
      pngChunk("IDAT", deflateSync(rows)),
      pngChunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

// Page windows return an outline independently of printed chunks.
export function pageWindowSource(pages: number) {
  const base = synthetic.readReply();
  const document = { ...source, page_count: pages, section_count: pages, chunk_count: pages };
  const chunks = Array.from({ length: pages }, (_, i) => ({
    ...base.chunks[0],
    chunk_id: `chunk-${i}`,
    section_id: `section-${i}`,
    section_path: [String(i + 1)],
    page_start: i + 1,
    page_end: i + 1,
    text: `${i + 1} Heading ${i + 1}\nPrinted content ${i + 1}`,
    html: `<h2>${i + 1} Heading ${i + 1}</h2><p>Printed content ${i + 1}</p>`,
  }));
  return {
    document,
    reply: (input: ToolRequest<"read">): ToolResponse<"read"> => ({
      ...base,
      section: input.section_id
        ? {
            ...base.section,
            section_id: input.section_id,
            path: chunks.find((c) => c.section_id === input.section_id)!.section_path,
          }
        : null,
      children: [],
      ...(input.pages
        ? {
            sections: chunks
              .filter((c) => c.page_start <= input.pages![1] && c.page_end >= input.pages![0])
              .map((c) => ({
                section_id: c.section_id,
                parent_id: null,
                path: c.section_path,
                title: `Heading ${c.page_start}`,
                page_start: c.page_start,
                page_end: c.page_end,
              })),
          }
        : {}),
      chunks: input.pages
        ? chunks.filter((c) => c.page_start >= input.pages![0] && c.page_end <= input.pages![1])
        : chunks.filter((c) => c.section_id === input.section_id),
    }),
  };
}
