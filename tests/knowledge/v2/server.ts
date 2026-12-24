import { createServer } from "node:http";
import { synthetic, syntheticPageImage, browserDocument, browserTable, browserRead, browserAnswer } from "./synthetic";
import type { ToolResponse } from "../../../src/shared/knowledge/v2/types";
const counts: Record<string, number> = {};
const feedback: ToolResponse<"reviews">["feedback"] = [];
const png = syntheticPageImage();
createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1:8022");
  const send = (value: unknown, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === "/counts") return send(counts);
  if (url.pathname === "/health") return send({ ok: true });
  if (url.pathname.startsWith("/v2/page/") || url.pathname.startsWith("/v2/figure/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(png);
    return;
  }
  const tool = url.pathname.split("/").at(-1)!;
  counts[tool] = (counts[tool] ?? 0) + 1;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) return send({ error: { code: "invalid_request", message: "Body too large" } }, 400);
  }
  const input = JSON.parse(raw || "{}");
  if (tool === "version") return send(synthetic.versionReply());
  if (tool === "documents")
    return send({
      documents:
        (!input.doc_ids || input.doc_ids.includes("synthetic-a")) &&
        (!input.document_types || input.document_types.includes("report"))
          ? [browserDocument()]
          : [],
    });
  if (tool === "suggestions") return send(synthetic.suggestionsReply());
  if (tool === "search") return send(synthetic.searchReply());
  if (tool === "read") {
    const reply = browserRead();
    if (input.pages) {
      const { section_id, parent_id, path, title, page_start, page_end } = reply.section;
      return send({
        ...reply,
        section: null,
        children: [],
        sections: [{ section_id, parent_id, path, title, page_start, page_end }],
      });
    }
    return send(reply);
  }
  if (tool === "table") return send(browserTable());
  if (tool === "page") {
    if (input.page === 2 && input.passage) await new Promise((resolve) => setTimeout(resolve, 200));
    return send({
      ...synthetic.pageReply(),
      page: input.page,
      boxes: input.passage ? synthetic.pageReply().boxes : [],
      matched: input.passage ? 1 : 0,
    });
  }
  if (tool === "check") return send(synthetic.checkReply());
  if (tool === "answer") return send({ ...browserAnswer(), conversation_id: input.conversation_id ?? "synthetic-a" });
  if (tool === "feedback") {
    feedback.unshift({
      target: input.target,
      doc_id: input.target.kind === "answer" ? null : "synthetic-a",
      vote: input.vote,
      comment: input.comment ?? null,
      user: input.user ?? null,
      at: new Date().toISOString(),
    });
    return send(synthetic.feedbackReply());
  }
  if (tool === "reviews") {
    const latest = feedback.find((row) => row.target.kind === "table");
    return send({
      feedback: feedback.slice(0, 500),
      flagged: [
        {
          table_id: "table-a",
          doc_id: "synthetic-a",
          source_id: "TEST-001",
          title: "Synthetic values",
          page_start: 1,
          page_end: 1,
          reason_code: "missing_values",
          reason: "One printed value needs review.",
          review: latest
            ? { state: latest.vote === 1 ? "confirmed" : "problem_reported", user: latest.user, at: latest.at }
            : { state: "not_reviewed", user: null, at: null },
        },
      ],
    });
  }
  send({ error: { code: "not_found", message: "Unknown synthetic operation" } }, 404);
}).listen(8022, "127.0.0.1");
