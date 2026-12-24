import { afterEach, describe, expect, it, vi } from "vitest";
import { streamExpand } from "@/lib/client/expand";

function sse(frames: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("streamExpand", () => {
  it("posts the notes to the unit's expand route, reports the text as it streams, and returns the final draft", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        'event: delta\ndata: {"text":"Short"}\n\n',
        'event: delta\ndata: {"text":" draft"}\n\n',
        'event: expanded\ndata: {"contentMd":"Short draft.","mock":true}\n\n',
      ])
    );
    vi.stubGlobal("fetch", fetchMock);
    const seen: string[] = [];
    const input = { notes: "make it shorter", currentDraft: "Long draft.", evidence: [{ sourceId: "pf-1", locator: "PF-1 p.3", text: "Excerpt." }] };
    const result = await streamExpand("doc-1:dose", input, (text) => seen.push(text));
    expect(result).toEqual({ contentMd: "Short draft.", mock: true });
    expect(seen).toEqual(["Short", "Short draft"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/units/doc-1%3Adose/expand",
      expect.objectContaining({ method: "POST", body: JSON.stringify(input) })
    );
  });

  it("throws the server's message from an error frame or a refused request", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse(['event: error\ndata: {"message":"Model unavailable"}\n\n'])));
    await expect(streamExpand("doc-1:dose", { notes: "x" }, () => {})).rejects.toThrow("Model unavailable");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Not allowed." }, { status: 403 })));
    await expect(streamExpand("doc-1:dose", { notes: "x" }, () => {})).rejects.toThrow("Not allowed.");
  });
});
