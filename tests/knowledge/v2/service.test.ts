import { expect, it, vi } from "vitest";
import { assembleSource } from "@/lib/knowledge/sections";
import { synthetic } from "./synthetic";
it("enumerates native chunks and sections without ranked search", async () => {
  const calls: string[] = [];
  const result = await assembleSource(synthetic.documentsReply().documents[0], {
    call: async (tool) => {
      calls.push(tool);
      return synthetic.readReply();
    },
  });
  expect(result.sections.map((s) => s.section_id)).toEqual(["section-a"]);
  expect(result.chunks).toHaveLength(1);
  expect(calls).not.toContain("search");
});
it("refuses incomplete counts rather than silently truncating", async () => {
  await expect(
    assembleSource(
      { ...synthetic.documentsReply().documents[0], chunk_count: 2 },
      { call: async () => synthetic.readReply() },
    ),
  ).rejects.toThrow("Incomplete");
});
it("enumerates 100-page windows and deduplicates matching rows", async () => {
  const windows: number[][] = [];
  const base = synthetic.readReply();
  const result = await assembleSource(
    { ...synthetic.documentsReply().documents[0], page_count: 245 },
    {
      call: async (_tool, input) => {
        if (input.pages) windows.push(input.pages);
        return base;
      },
    },
  );
  expect(windows).toEqual([
    [1, 100],
    [101, 200],
    [201, 245],
  ]);
  expect(result.chunks).toHaveLength(1);
  expect(result.sections).toHaveLength(1);
});
it.each(["chunk", "section"])("rejects conflicting duplicate %s indexes", async (kind) => {
  let count = 0;
  await expect(
    assembleSource(
      { ...synthetic.documentsReply().documents[0], page_count: 101 },
      {
        call: async () => {
          const reply = synthetic.readReply();
          if (++count > 1) {
            if (kind === "chunk") reply.chunks[0].text = "Conflicting printed text";
            else reply.section.title = "Conflicting heading";
          }
          return reply;
        },
      },
    ),
  ).rejects.toThrow("Conflicting source index");
});
it("completes a large index including tables and parent sections", async () => {
  const base = synthetic.readReply();
  const chunks = Array.from({ length: 1200 }, (_, i) => ({
    ...base.chunks[0],
    chunk_id: `chunk-${i}`,
    page_start: (i % 400) + 1,
    page_end: (i % 400) + 1,
    kind: i % 3 === 0 ? ("table" as const) : ("section" as const),
    table_id: i % 3 === 0 ? `table-${i}` : null,
    section_id: `section-${i % 400}`,
  }));
  const sections = Array.from({ length: 400 }, (_, i) => ({
    ...base.section,
    section_id: `section-${i}`,
    path: [String(i + 1)],
    page_start: i + 1,
    page_end: i + 1,
    parent_id: i ? "section-0" : null,
  }));
  const document = {
    ...synthetic.documentsReply().documents[0],
    page_count: 400,
    chunk_count: 1200,
    section_count: 400,
    table_count: 400,
  };
  const result = await assembleSource(document, {
    call: async (_tool, input) => ({
      ...base,
      section: input.section_id ? sections.find((s) => s.section_id === input.section_id)! : null,
      children: input.pages
        ? sections.filter((s) => s.page_start >= input.pages![0] && s.page_end <= input.pages![1])
        : [],
      chunks: input.pages
        ? chunks.filter((c) => c.page_start >= input.pages![0] && c.page_end <= input.pages![1])
        : chunks.filter((c) => c.section_id === input.section_id),
    }),
  });
  expect(result.sections.map((s) => s.section_id)).toEqual(sections.map((s) => s.section_id));
  expect(result.chunks).toHaveLength(1200);
  expect(new Set(result.chunks.map((c) => c.chunk_id)).size).toBe(1200);
  expect(result.chunks.filter((c) => c.kind === "table")).toHaveLength(400);
  expect(result.chunks.map((c) => c.page_start)).toEqual(
    [...result.chunks.map((c) => c.page_start)].sort((a, b) => a - b),
  );
});

it.each([10, 400])("loads a %i-page document outline in page windows without section calls", async (pages) => {
  const { pageWindowSource } = await import("./synthetic");
  const { document, reply } = pageWindowSource(pages);
  let active = 0,
    peak = 0;
  const call = vi.fn(async (_tool, input) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    return reply(input);
  });
  const result = await assembleSource(document, { call });
  expect(call.mock.calls.filter(([, input]) => input.pages)).toHaveLength(Math.ceil(pages / 100));
  expect(call).toHaveBeenCalledTimes(Math.ceil(pages / 100));
  expect(peak).toBe(Math.min(4, Math.ceil(pages / 100)));
  expect(result.sections).toHaveLength(pages);
  expect(result.chunks).toHaveLength(pages);
});

it.each([10, 400])("avoids redundant section reads when a %i-page reply includes the section index", async (pages) => {
  const call = vi.fn(async () => synthetic.readReply());
  await assembleSource({ ...synthetic.documentsReply().documents[0], page_count: pages }, { call });
  expect(call).toHaveBeenCalledTimes(Math.ceil(pages / 100));
});
it("splits a page window only when it exceeds the response bound", async () => {
  const base = synthetic.readReply();
  const call = vi.fn(async (_tool, input) => {
    if (input.pages && input.pages[1] - input.pages[0] + 1 > 50)
      throw Object.assign(new Error("response limit"), { status: 502, code: "upstream_response" });
    return base;
  });
  const result = await assembleSource({ ...synthetic.documentsReply().documents[0], page_count: 100 }, { call });
  expect(call.mock.calls.map(([, input]) => input.pages)).toEqual([
    [1, 100],
    [1, 50],
    [51, 100],
  ]);
  expect(result.chunks).toHaveLength(1);
});
it("discovers heading-only descendants when the catalog section count is still incomplete", async () => {
  const base = synthetic.readReply();
  const branch = {
    ...base.section,
    section_id: "branch",
    parent_id: "section-a",
    path: ["1", "1.1"],
    text: "",
    html: "",
  };
  const leaf = { ...branch, section_id: "leaf", parent_id: "branch", path: ["1", "1.1", "1.1.1"] };
  const call = vi.fn(async (_tool, input) =>
    input.pages
      ? { ...base, section: null }
      : input.section_id === "section-a"
        ? { ...base, children: [branch] }
        : { ...base, section: branch, children: [leaf], chunks: [] },
  );
  const detail = await assembleSource({ ...synthetic.documentsReply().documents[0], section_count: 3 }, { call });
  expect(detail.sections.map((s) => s.section_id)).toEqual(["section-a", "branch", "leaf"]);
  expect(call).toHaveBeenCalledTimes(3);
});

it("rejects incomplete page-window outlines without per-section fallback", async () => {
  const { pageWindowSource } = await import("./synthetic");
  const { document, reply } = pageWindowSource(10);
  const call = vi.fn(async (_tool, input) => ({ ...reply(input), sections: [] }));
  await expect(assembleSource(document, { call })).rejects.toThrow("Incomplete source index");
  expect(call).toHaveBeenCalledTimes(1);
});
it("assembles printed section content from chunks across overlapping windows", async () => {
  const base = synthetic.readReply();
  const summary = {
    section_id: "section-a",
    parent_id: null,
    path: ["1"],
    title: "Heading",
    page_start: 1,
    page_end: 101,
  };
  const call = vi.fn(async (_tool, input) => ({
    ...base,
    section: null,
    children: [],
    sections: [summary],
    chunks: [
      {
        ...base.chunks[0],
        chunk_id: `chunk-${input.pages![0]}`,
        text: `Printed ${input.pages![0]}`,
        html: `<p>Printed ${input.pages![0]}</p>`,
        page_start: input.pages![0],
        page_end: input.pages![0],
      },
    ],
  }));
  const detail = await assembleSource(
    { ...synthetic.documentsReply().documents[0], page_count: 101, chunk_count: 2 },
    { call },
  );
  expect(detail.sections[0].text).toBe("Printed 1\n\nPrinted 101");
  expect(detail.sections[0].html).toBe("<p>Printed 1</p>\n<p>Printed 101</p>");
  expect(call).toHaveBeenCalledTimes(2);
});
it("leaves section HTML to the section read when a text chunk has no printed HTML", async () => {
  const base = synthetic.readReply();
  const { section_id, parent_id, path, title, page_start, page_end } = base.section;
  const chunks = [
    { ...base.chunks[0], html: null, text: "Printed <script> & text" },
    {
      ...base.chunks[0],
      chunk_id: "table",
      kind: "table" as const,
      html: "<table><tr><td>10</td></tr></table>",
      text: "10",
    },
    {
      ...base.chunks[0],
      chunk_id: "figure",
      kind: "figure" as const,
      html: null,
      text: "Engine description",
      notes: { image: "figures/f001.png" },
    },
  ];
  const detail = await assembleSource(
    { ...synthetic.documentsReply().documents[0], chunk_count: 3, table_count: 1, figure_count: 1 },
    {
      call: async () => ({
        ...base,
        section: null,
        sections: [{ section_id, parent_id, path, title, page_start, page_end }],
        chunks,
      }),
    },
  );
  expect(detail.sections[0].html).toBe("");
  expect(detail.sections[0].text).toBe("Printed <script> & text\n\n10");
});
it("assembles section HTML from chunks when every printed chunk has HTML", async () => {
  const base = synthetic.readReply();
  const { section_id, parent_id, path, title, page_start, page_end } = base.section;
  const chunks = [
    { ...base.chunks[0], html: "<p>Printed text</p>", text: "Printed text" },
    {
      ...base.chunks[0],
      chunk_id: "table",
      kind: "table" as const,
      html: "<table><tr><td>10</td></tr></table>",
      text: "10",
    },
    {
      ...base.chunks[0],
      chunk_id: "figure",
      kind: "figure" as const,
      html: null,
      text: "Engine description",
      notes: { image: "figures/f001.png" },
    },
  ];
  const detail = await assembleSource(
    { ...synthetic.documentsReply().documents[0], chunk_count: 3, table_count: 1, figure_count: 1 },
    {
      call: async () => ({
        ...base,
        section: null,
        sections: [{ section_id, parent_id, path, title, page_start, page_end }],
        chunks,
      }),
    },
  );
  expect(detail.sections[0].html).toBe(
    '<p>Printed text</p>\n<table><tr><td>10</td></tr></table>\n<figure data-figure="f001.png"></figure>',
  );
});
