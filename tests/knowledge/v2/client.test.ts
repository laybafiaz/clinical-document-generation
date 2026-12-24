import { expect, it, vi } from "vitest";
import { knowledgeClient } from "@/lib/knowledge/client";
import { SearchV2Client } from "@/server/knowledge/v2/client";
import { synthetic } from "./synthetic";
it("uses v2 paths without forwarding browser credentials on loopback", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    Response.json(synthetic.searchReply()),
  );
  const client = new SearchV2Client({ baseUrl: "http://127.0.0.1:8021", audience: null, fetch: fetcher });
  await client.call("search", synthetic.searchRequest());
  expect(fetcher.mock.calls[0][0]).toBe("http://127.0.0.1:8021/v2/tool/search");
  expect(fetcher.mock.calls[0][1]?.headers).toEqual({ "Content-Type": "application/json" });
});
it.each([
  "https://foreign.invalid/path",
  "http://foreign.invalid",
  "https://user:pass@service.run.app",
  "https://service.run.app?q=x",
])("refuses unsafe service origins %s", (baseUrl) => {
  expect(() => new SearchV2Client({ baseUrl })).toThrow();
});
it("uses the explicit canonical audience and rejects malformed replies", async () => {
  const token = vi.fn(async () => ({ Authorization: "Bearer synthetic" }));
  const fetcher = vi.fn(async () => Response.json({ hits: "bad" }));
  const client = new SearchV2Client({
    baseUrl: "https://tag---service.run.app",
    audience: "https://service.run.app",
    fetch: fetcher,
    authHeaders: token,
  });
  await expect(client.call("search", synthetic.searchRequest())).rejects.toMatchObject({ status: 502 });
  expect(token).toHaveBeenCalledWith("https://service.run.app");
});
it("maps a typed upstream refusal without exposing its message", async () => {
  const client = new SearchV2Client({
    baseUrl: "http://127.0.0.1:8021",
    fetch: async () =>
      Response.json({ error: { code: "not_found", message: "private payload", field: null } }, { status: 404 }),
  });
  await expect(client.call("read", synthetic.readRequest())).rejects.toMatchObject({
    status: 404,
    code: "not_found",
    message: "Source resource not found.",
  });
});
it("bounds a stalled identity provider without issuing a late service request", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn();
  const client = new SearchV2Client({
    baseUrl: "https://service.run.app",
    fetch: fetcher,
    authHeaders: () => new Promise(() => {}),
  });
  const pending = expect(client.call("documents", {})).rejects.toMatchObject({ status: 504 });
  await vi.advanceTimersByTimeAsync(30001);
  await pending;
  expect(fetcher).not.toHaveBeenCalled();
  vi.useRealTimers();
});

it("preserves a bodyless conditional asset reply through the transport", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    expect(new Headers(init?.headers).get("if-none-match")).toBe('"image-1"');
    return new Response(null, { status: 304, headers: { etag: '"image-1"' } });
  });
  const client = new SearchV2Client({ baseUrl: "http://127.0.0.1:8021", fetch: fetcher });
  const reply = await client.asset("/v2/page/synthetic-a/1.png", { ifNoneMatch: '"image-1"' });
  expect(reply.status).toBe(304);
  expect(reply.headers.get("etag")).toBe('"image-1"');
  expect(await reply.text()).toBe("");
});
it("retains the response-bound error code so page windows can shrink", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: "upstream_response", message: "Response exceeded limits" } }), {
          status: 502,
        }),
    ),
  );
  try {
    await expect(knowledgeClient.call("read", synthetic.readRequest())).rejects.toMatchObject({
      status: 502,
      code: "upstream_response",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("calls suggestions through the signed browser endpoint and validates replies", async () => {
  const fetcher = vi.fn(async () => Response.json(synthetic.suggestionsReply()));
  vi.stubGlobal("fetch", fetcher);
  try {
    expect(await knowledgeClient.call("suggestions", {})).toEqual(synthetic.suggestionsReply());
    expect(fetcher).toHaveBeenCalledWith(
      "/api/knowledge/suggestions",
      expect.objectContaining({ credentials: "same-origin", method: "POST", body: "{}" }),
    );
    fetcher.mockResolvedValueOnce(
      Response.json({ questions: [{ ...synthetic.suggestionsReply().questions[0], question: "" }] }),
    );
    await expect(knowledgeClient.call("suggestions", {})).rejects.toMatchObject({ status: 502 });
  } finally {
    vi.unstubAllGlobals();
  }
});
