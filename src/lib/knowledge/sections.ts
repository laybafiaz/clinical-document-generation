import { figureName } from "./figures";
import type { SourceDocument, SourceDetail, SourceChunk, SourceSection } from "@/shared/knowledge/v2/model";
import type { ToolRequest, ToolResponse } from "@/shared/knowledge/v2/types";
export async function assembleSource(
  document: SourceDocument,
  client: {
    call(tool: "read", input: ToolRequest<"read">, options?: { signal?: AbortSignal }): Promise<ToolResponse<"read">>;
  },
  signal?: AbortSignal,
  options: { initialPage?: number; onProgress?: (detail: SourceDetail) => void } = {},
): Promise<SourceDetail> {
  if (document.status === "parked") return { document, sections: [], chunks: [] };
  const chunks = new Map<string, SourceChunk>(),
    sections = new Map<string, SourceSection>();
  function add<T>(map: Map<string, T>, id: string, row: T) {
    const prior = map.get(id);
    if (prior && JSON.stringify(prior) !== JSON.stringify(row)) throw new Error("Conflicting source index");
    map.set(id, row);
  }
  const selected = new Set<string>();
  const summaries = new Map<string, NonNullable<ToolResponse<"read">["sections"]>[number]>();
  let hasOutline = false;
  const merge = (reply: ToolResponse<"read">) => {
    if (reply.doc_id !== document.doc_id) throw new Error("Source identity mismatch");
    if (reply.sections !== undefined) {
      hasOutline = true;
      for (const section of reply.sections) add(summaries, section.section_id, section);
    }
    for (const chunk of reply.chunks) {
      if (chunk.doc_id !== document.doc_id) throw new Error("Source identity mismatch");
      add(chunks, chunk.chunk_id, chunk);
    }
    for (const section of [...reply.children, ...(reply.section ? [reply.section] : [])]) {
      if (section.doc_id !== document.doc_id) throw new Error("Source identity mismatch");
      add(sections, section.section_id, section);
    }
  };
  const detail = (): SourceDetail => {
    const ordered = [...chunks.values()].sort((a, b) => a.page_start - b.page_start);
    const bySection = new Map<string, SourceChunk[]>();
    for (const chunk of ordered) {
      if (!chunk.section_id) continue;
      const rows = bySection.get(chunk.section_id) || [];
      rows.push(chunk);
      bySection.set(chunk.section_id, rows);
    }
    const outline = new Map(sections);
    for (const summary of summaries.values()) {
      const rows = bySection.get(summary.section_id) || [];
      const printed = rows.filter((c) => c.kind !== "figure");
      // Section text chunks may carry no printed HTML; leave html empty so the reader reads the section.
      const complete = printed.length > 0 && printed.every((c) => c.html);
      outline.set(summary.section_id, {
        ...summary,
        doc_id: document.doc_id,
        text: printed.map((c) => c.text).join("\n\n"),
        html: !complete
          ? ""
          : rows
              .map((c) => {
                if (c.kind === "figure") {
                  const name = figureName(c.notes?.image);
                  return name ? `<figure data-figure="${name}"></figure>` : "";
                }
                return (
                  c.html || `<p>${c.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`
                );
              })
              .filter(Boolean)
              .join("\n"),
      });
    }
    return {
      document,
      sections: [...outline.values()].sort(
        (a, b) =>
          a.page_start - b.page_start || a.path.join(".").localeCompare(b.path.join("."), undefined, { numeric: true }),
      ),
      chunks: ordered,
    };
  };
  const progress = () => {
    if (!signal?.aborted) options.onProgress?.(detail());
  };
  // Page ranges have no page-span cap. Keep normal windows at 100 pages
  // and the transport's 16 MiB bound; four requests share the queue.
  const windows = Array.from({ length: Math.ceil(document.page_count / 100) }, (_, i): [number, number] => [
    i * 100 + 1,
    Math.min(document.page_count, (i + 1) * 100),
  ]);
  const initial = windows.findIndex(
    ([first, last]) => (options.initialPage || 1) >= first && (options.initialPage || 1) <= last,
  );
  if (initial > 0) windows.unshift(...windows.splice(initial, 1));
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, windows.length) }, async () => {
      while (next < windows.length) {
        if (signal?.aborted) throw new Error("Source index cancelled");
        const pages = windows[next++];
        try {
          merge(await client.call("read", { doc_id: document.doc_id, pages }, { signal }));
          progress();
        } catch (error) {
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "upstream_response" &&
            pages[0] < pages[1]
          ) {
            const middle = Math.floor((pages[0] + pages[1]) / 2);
            windows.push([pages[0], middle], [middle + 1, pages[1]]);
          } else throw error;
        }
      }
    }),
  );
  const pending = () =>
    [
      ...new Set(
        [...chunks.values()]
          .map((c) => c.section_id)
          .filter((id): id is string => Boolean(id))
          .concat([...sections.values()].flatMap((s) => [s.section_id, ...(s.parent_id ? [s.parent_id] : [])])),
      ),
    ].filter((id) => !selected.has(id) && (!sections.has(id) || sections.size < document.section_count));
  while (!hasOutline && pending().length) {
    const ids = pending().slice(0, 4);
    ids.forEach((id) => selected.add(id));
    const replies = await Promise.all(
      ids.map((section_id) => client.call("read", { doc_id: document.doc_id, section_id }, { signal })),
    );
    replies.forEach(merge);
    progress();
    if (sections.size > document.section_count || selected.size > 100000) throw new Error("Conflicting source counts");
  }
  const values = [...chunks.values()];
  if (
    values.length !== document.chunk_count ||
    (hasOutline ? summaries.size : sections.size) !== document.section_count ||
    values.filter((c) => c.kind === "table").length !== document.table_count
  )
    throw new Error("Incomplete source index");
  return detail();
}
export function sanitizeSourceHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const allowed = new Set([
    "P",
    "DIV",
    "SPAN",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "TABLE",
    "THEAD",
    "TBODY",
    "TFOOT",
    "TR",
    "TH",
    "TD",
    "CAPTION",
    "COLGROUP",
    "COL",
    "SUP",
    "SUB",
    "STRONG",
    "EM",
    "B",
    "I",
    "U",
    "BR",
    "UL",
    "OL",
    "LI",
    "BLOCKQUOTE",
    "FIGURE",
    "FIGCAPTION",
    "A",
  ]);
  for (const element of Array.from(parsed.body.querySelectorAll("*"))) {
    if (!allowed.has(element.tagName)) {
      element.remove();
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const allowedSpan =
        ["rowspan", "colspan"].includes(attribute.name) &&
        ["TD", "TH"].includes(element.tagName) &&
        /^\d{1,3}$/.test(attribute.value) &&
        Number(attribute.value) > 0;
      const allowedFigure =
        attribute.name === "data-figure" &&
        element.tagName === "FIGURE" &&
        /^[A-Za-z0-9_-]+\.(png|jpg|jpeg|gif)$/i.test(attribute.value);
      if (!allowedSpan && !allowedFigure) element.removeAttribute(attribute.name);
    }
  }
  return parsed.body.innerHTML;
}
