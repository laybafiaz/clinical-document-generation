import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/knowledge/feedback/route";
import { makeDeps, setDeps } from "@/server/deps";
import { MemoryDatabase } from "@/server/data/memory";
import { testConfig } from "../../support/env";
import { request, seedRoster } from "../../support/skills";
import { synthetic } from "./synthetic";
let deps: ReturnType<typeof makeDeps>;
let roster: Awaited<ReturnType<typeof seedRoster>>;
beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));
it("requires a signed session before calling upstream", async () => {
  const call = vi.spyOn(deps.searchV2, "call");
  expect((await POST(new Request("http://localhost:3001/api/knowledge/feedback", { method: "POST" }))).status).toBe(
    401,
  );
  expect(call).not.toHaveBeenCalled();
});
it("rejects spoofed identity and cross-origin requests before calling upstream", async () => {
  const call = vi.spyOn(deps.searchV2, "call");
  expect(
    (
      await POST(
        request("/api/knowledge/feedback", "POST", roster.cookie(roster.sarah), {
          ...synthetic.feedbackRequest(),
          user: "spoof@example.invalid",
        }),
      )
    ).status,
  ).toBe(422);
  const req = request("/api/knowledge/feedback", "POST", roster.cookie(roster.sarah), synthetic.feedbackRequest());
  req.headers.set("origin", "https://foreign.invalid");
  expect((await POST(req)).status).toBe(403);
  expect(call).not.toHaveBeenCalled();
});
it("delegates the signed user's identity", async () => {
  const call = vi.spyOn(deps.searchV2, "call").mockResolvedValue(synthetic.feedbackReply());
  expect(
    (await POST(request("/api/knowledge/feedback", "POST", roster.cookie(roster.sarah), synthetic.feedbackRequest())))
      .status,
  ).toBe(200);
  expect(call.mock.calls[0][1]).toMatchObject({ user: roster.sarah.email });
});

it.each(["pages", "figures"])("forwards browser conditional headers through signed %s routes", async (kind) => {
  const { GET } =
    kind === "pages"
      ? await import("@/app/api/knowledge/assets/pages/[docId]/[page]/route")
      : await import("@/app/api/knowledge/assets/figures/[docId]/[name]/route");
  const call = vi.spyOn(deps.searchV2, "call").mockResolvedValue(synthetic.documentsReply());
  const asset = vi
    .spyOn(deps.searchV2, "asset")
    .mockResolvedValue(new Response(null, { status: 304, headers: { etag: '"image-1"' } }));
  const req = request(
    `/api/knowledge/assets/${kind}/synthetic-a/${kind === "pages" ? "1" : "figure.png"}`,
    "GET",
    roster.cookie(roster.sarah),
  );
  req.headers.set("if-none-match", '"image-1"');
  const params: Record<string, string> =
    kind === "pages" ? { docId: "synthetic-a", page: "1" } : { docId: "synthetic-a", name: "figure.png" };
  const reply = await GET(req, { params: Promise.resolve(params) });
  expect(reply.status).toBe(304);
  expect(await reply.text()).toBe("");
  expect(reply.headers.get("etag")).toBe('"image-1"');
  expect(reply.headers.get("cache-control")).toBe("private, max-age=3600");
  expect(asset).toHaveBeenCalledWith(expect.stringMatching(/^\/v2\//), {
    signal: req.signal,
    ifNoneMatch: '"image-1"',
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(asset).toHaveBeenCalledTimes(1);
});

it("serves suggestions through the signed, same-origin Knowledge boundary", async () => {
  const { POST: suggestions } = await import("@/app/api/knowledge/suggestions/route");
  const call = vi.spyOn(deps.searchV2, "call").mockResolvedValue(synthetic.suggestionsReply());
  expect(
    (await suggestions(new Request("http://localhost:3001/api/knowledge/suggestions", { method: "POST" }))).status,
  ).toBe(401);
  const invalid = request("/api/knowledge/suggestions", "POST", roster.cookie(roster.sarah), { doc_ids: [""] });
  expect((await suggestions(invalid)).status).toBe(422);
  const foreign = request("/api/knowledge/suggestions", "POST", roster.cookie(roster.sarah), {});
  foreign.headers.set("origin", "https://foreign.invalid");
  expect((await suggestions(foreign)).status).toBe(403);
  expect(call).not.toHaveBeenCalled();
  const input = { doc_ids: ["synthetic-a"] };
  const reply = await suggestions(request("/api/knowledge/suggestions", "POST", roster.cookie(roster.sarah), input));
  expect(reply.status).toBe(200);
  expect(await reply.json()).toEqual(synthetic.suggestionsReply());
  expect(call).toHaveBeenCalledExactlyOnceWith("suggestions", input, { signal: expect.any(AbortSignal) });
});
