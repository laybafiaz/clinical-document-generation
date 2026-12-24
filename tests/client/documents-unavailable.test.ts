import { afterEach, describe, expect, it, vi } from "vitest";
import { backend } from "@/lib/client/backend";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const doc = {
  id: "doc-1",
  skillId: "skill-1",
  skillRev: "1",
  modelId: "gemini-3.1-flash-lite",
  createdAt: "2026-10-02T12:00:00.000Z",
  owner: "sarah.chen@example.com",
  title: "Week 40",
};

describe("document client calls", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("use the documents API", async () => {
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const method = init?.method ?? "GET";
      if (path.endsWith("/api/documents") && method === "GET") {
        return json({ documents: [{ doc, skillTitle: "Week 40", unitCount: 1, statusCounts: { PENDING: 1 } }] });
      }
      if (path.endsWith("/api/documents") && method === "POST") {
        return json({ doc, units: [] }, 201);
      }
      if (path.endsWith("/generate") && method === "POST") {
        return new Response("event: done\ndata: {}\n\n", { status: 200 });
      }
      return json({
        doc,
        units: [{ sectionId: "background", heading: "Background", contentMd: "Draft text", status: "FILLED_CITED" }],
        skill: { title: "Week 40", sections: [{ id: "background", heading: "Background" }] },
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const listed = await backend.listDocuments();
    expect(listed[0]?.title).toBe("Week 40");
    expect(listed[0]?.status).toBe("draft");

    const started = await backend.startDocument("skill-1", "Week 40");
    expect(started.id).toBe("doc-1");
    expect(started.output).toBe("");

    const read = await backend.getDocument("doc-1");
    expect(read.output).toContain("Draft text");

    const generated = await backend.generateDocument("doc-1");
    expect(generated.output).toContain("Draft text");

    const urls = fetchSpy.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.endsWith("/api/documents"))).toBe(true);
    expect(urls.some((url) => url.includes("/api/documents/doc-1/generate"))).toBe(true);
  });

  it("send the Library sources chosen for a new document", async () => {
    const fetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => json({ doc, units: [] }, 201));
    vi.stubGlobal("fetch", fetchSpy);

    await backend.startDocument("skill-1", "Week 40", ["demo-sample-handling"]);
    await backend.startDocument("skill-1", "Week 40");

    const sent = fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).sourceIds);
    expect(sent).toEqual([["demo-sample-handling"], []]);
  });

  it("send the author's instructions as typed, and leave the field out when there are none", async () => {
    const fetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => json({ doc, units: [] }, 201));
    vi.stubGlobal("fetch", fetchSpy);

    await backend.startDocument("skill-1", "Week 40", [], "Keep it short.");
    await backend.startDocument("skill-1", "Week 40", [], "\u2028");
    await backend.startDocument("skill-1", "Week 40");

    const bodies = fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[0].instructions).toBe("Keep it short.");
    // Not dropped by the client: the server refuses U+2028 with invalid_instructions.
    expect(bodies[1].instructions).toBe("\u2028");
    expect("instructions" in bodies[2]).toBe(false);
  });
});
