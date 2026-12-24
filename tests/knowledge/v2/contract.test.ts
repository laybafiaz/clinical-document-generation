import { expect, it } from "vitest";
import type { ToolRequest } from "@/shared/knowledge/v2/types";
import { tools } from "@/shared/knowledge/v2/types";
const page: ToolRequest<"page"> = { doc_id: "synthetic-a", page: 2, passage: "Samples were measured." };
// @ts-expect-error page is an integer
const invalid: ToolRequest<"page"> = { doc_id: "synthetic-a", page: "2" };
void invalid;
it("types all eleven tools from the published contract", () => {
  expect(tools).toHaveLength(11);
  expect(page.passage).toBe("Samples were measured.");
});

it("regenerates types when the external schema changes in memory", async () => {
  const { readFile } = await import("node:fs/promises");
  const { generate } = await import("../../../scripts/search-contract");
  const schema = JSON.parse(await readFile("contracts/search-v2.openapi.yaml", "utf8"));
  const original = await generate(JSON.stringify(schema));
  schema.components.schemas.PageRequest.properties.synthetic_marker = { type: "string" };
  expect(await generate(JSON.stringify(schema))).not.toBe(original);
});

it("validates metadata-only page-window sections", async () => {
  const { responseSchemas } = await import("@/shared/knowledge/v2/schemas");
  const { synthetic } = await import("./synthetic");
  const sections = [
    { section_id: "heading", parent_id: null, path: ["1"], title: "Heading", page_start: 1, page_end: 2 },
  ];
  const reply = { ...synthetic.readReply(), section: null, children: [], sections };
  expect(responseSchemas.read.parse(reply)).toEqual(reply);
  expect(responseSchemas.read.safeParse({ ...reply, sections: [{ ...sections[0], text: "body" }] }).success).toBe(
    false,
  );
});

it("validates suggestions request and reply limits", async () => {
  const { requestSchemas, responseSchemas } = await import("@/shared/knowledge/v2/schemas");
  const { synthetic } = await import("./synthetic");
  expect(requestSchemas.suggestions.parse({})).toEqual({});
  expect(requestSchemas.suggestions.safeParse({ doc_ids: ["same", "same"] }).success).toBe(false);
  expect(requestSchemas.suggestions.safeParse({ extra: true }).success).toBe(false);
  const question = synthetic.suggestionsReply().questions[0];
  expect(responseSchemas.suggestions.parse({ questions: [question] })).toEqual({ questions: [question] });
  for (const invalid of [
    { origin: "unknown" },
    { id: "bad id" },
    { group: "" },
    { group: " " },
    { question: " " },
    { question: "x".repeat(301) },
    { source_ids: [] },
    { source_ids: [""] },
    { source_ids: [" "] },
  ]) {
    expect(responseSchemas.suggestions.safeParse({ questions: [{ ...question, ...invalid }] }).success).toBe(false);
  }
  expect(responseSchemas.suggestions.safeParse({ questions: Array(529).fill(question) }).success).toBe(false);
});

it("counts suggestion lengths in code points, as JSON Schema and the Python validator do", async () => {
  const { responseSchemas } = await import("@/shared/knowledge/v2/schemas");
  const { synthetic } = await import("./synthetic");
  const question = synthetic.suggestionsReply().questions[0];
  // The same sample as shared/knowledge's validator test: characters outside the Basic Multilingual Plane.
  const x = "\u{1D465}";
  const parse = (change: object) => responseSchemas.suggestions.safeParse({ questions: [{ ...question, ...change }] });
  expect(parse({ question: x.repeat(300), group: x.repeat(60) }).success).toBe(true);
  expect(parse({ question: x.repeat(301) }).success).toBe(false);
  expect(parse({ group: x.repeat(61) }).success).toBe(false);
});
