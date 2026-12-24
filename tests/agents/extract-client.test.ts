import { describe, expect, it } from "vitest";
import { agentsClient, EXTRACT_TIMEOUT_MS, type ExtractInput, type LogEntry } from "@/server/agents/client";
import { EXTRACT_MAX_BYTES, EXTRACT_MEDIA_TYPES } from "@/server/agents/contract";

// The client's POST /extract against a fake server: no network. The file and its text are synthetic.

const BASE = "https://run-docgen-agents-test.a.run.app";
const SECRET_TEXT = "SYNTHETIC-EXTRACT-TEXT XY-1234 stability at 25 C.";
const FILE: ExtractInput = {
  fileName: "XY-1234_Stability_Study.pdf",
  mediaType: EXTRACT_MEDIA_TYPES.pdf,
  bytes: new TextEncoder().encode("%PDF-1.7 synthetic"),
  correlationId: "corr-extract-1",
  options: { images: true, renderPages: false },
};

const answer = (fields: Record<string, unknown> = {}) => ({
  contract: "docgen-extract",
  version: "1",
  fileName: FILE.fileName,
  mediaType: FILE.mediaType,
  pages: 2,
  text: `[[page 1]]\nStability\n\n${SECRET_TEXT}\n[[page 2]]\nResults`,
  truncated: false,
  images: [{ page: 2, index: 0, kind: "raster", mime: "image/png", width: 80, height: 80, bytes: Buffer.from("png").toString("base64") }],
  charts: [{ page: 2, title: "Assay over time", table: [["Month", "Assay"], ["0", "100"]] }],
  warnings: [],
  ...fields,
});

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function server(reply: (seen: Seen) => Response | Promise<Response>, extra: { idToken?: (audience: string) => Promise<string | null>; extractTimeoutMs?: number } = {}) {
  const seen: Seen[] = [];
  const logs: LogEntry[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Seen = {
      url: String(url),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: init?.body ? JSON.parse(String(init.body)) : {},
    };
    seen.push(call);
    const signal = init?.signal;
    const response = await reply(call);
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    return response;
  }) as typeof fetch;
  const client = agentsClient({ baseUrl: BASE, fetchImpl, idToken: extra.idToken ?? (async () => "Bearer synthetic-token"), extractTimeoutMs: extra.extractTimeoutMs, log: (entry) => logs.push(entry) });
  return { client, seen, logs };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const envelope = (code: string) => ({ error: { code, message: `synthetic ${code}` }, correlationId: "corr-extract-1" });

describe("agents client extract", () => {
  it("posts the file as base64 under the contract with the identity token, and returns the validated answer", async () => {
    const { client, seen } = server(() => json(200, answer()));
    const outcome = await client.extract!(FILE);
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.result.text).toContain(SECRET_TEXT);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: `${BASE}/extract`, method: "POST", headers: { Authorization: "Bearer synthetic-token", "Content-Type": "application/json" } });
    expect(seen[0].body).toEqual({
      contractVersion: "1",
      fileName: FILE.fileName,
      mediaType: "application/pdf",
      bytes: Buffer.from(FILE.bytes).toString("base64"),
      correlationId: "corr-extract-1",
      options: { images: true, renderPages: false },
    });
  });

  it("refuses a file over 20 MiB before sending anything", async () => {
    const { client, seen } = server(() => json(200, answer()));
    const outcome = await client.extract!({ ...FILE, bytes: new Uint8Array(EXTRACT_MAX_BYTES + 1) });
    expect(outcome).toEqual({ ok: false, code: "too_large" });
    expect(seen).toHaveLength(0);
  });

  it.each([
    [413, envelope("request_too_large"), "too_large"],
    [413, envelope("document_too_large"), "too_large"],
    [422, envelope("unreadable_document"), "unreadable_document"],
    [422, envelope("too_many_pages"), "too_many_pages"],
    [422, envelope("workbook_too_large"), "workbook_too_large"],
    [422, envelope("unsupported_media_type"), "unsupported_media_type"],
    [422, envelope("media_type_mismatch"), "media_type_mismatch"],
    [422, envelope("encrypted"), "encrypted"],
    [422, envelope("something_new"), "refused"],
    [400, envelope("invalid_request"), "refused"],
    [404, { detail: "Not Found" }, "unavailable"],
    [503, { error: "down" }, "unavailable"],
  ] as const)("maps an answer of %i (%j) to %s", async (status, body, code) => {
    const { client } = server(() => json(status, body));
    const outcome = await client.extract!(FILE);
    expect(outcome).toMatchObject({ ok: false, code, upstreamStatus: status });
  });

  it("keeps the agents' code on a refusal, never their message", async () => {
    const { client, logs } = server(() => json(422, envelope("encrypted")));
    const outcome = await client.extract!(FILE);
    expect(outcome).toEqual({ ok: false, code: "encrypted", upstreamStatus: 422, agentCode: "encrypted" });
    expect(JSON.stringify(logs)).not.toContain("synthetic encrypted");
  });

  it("refuses an answer outside the contract, of another type, or for another file", async () => {
    for (const body of [answer({ contract: "other" }), answer({ mediaType: EXTRACT_MEDIA_TYPES.docx }), answer({ fileName: "another-file.pdf" }), answer({ images: [{ page: 1 }] }), "not json"]) {
      const { client } = server(() => (typeof body === "string" ? new Response(body, { status: 200 }) : json(200, body)));
      expect(await client.extract!(FILE)).toMatchObject({ ok: false, code: "invalid_response" });
    }
  });

  it("passes the metadata of a 1.1 answer through, and reads a 1 answer that has none", async () => {
    const metadata = {
      title: "XY-1234 Stability Report",
      creation_date: "2026-01-02T03:04:05+02:00",
      page_count: 2,
      encrypted: false,
      form_fields: 0,
      has_toc: true,
      toc: [{ level: 1, title: "Introduction", page: 1 }],
      later_field: "kept",
    };
    const withMetadata = server(() => json(200, answer({ version: "1.1", metadata })));
    const outcome = await withMetadata.client.extract!(FILE);
    expect(outcome.ok && outcome.result.metadata).toEqual(metadata);
    expect(withMetadata.seen[0].body.contractVersion).toBe("1");
    const old = await server(() => json(200, answer())).client.extract!(FILE);
    expect(old.ok && old.result.metadata).toBeUndefined();
  });

  it("passes DOCX headings through, and drops a metadata object that does not fit instead of failing the file", async () => {
    const docx = { ...FILE, fileName: "Template.docx", mediaType: EXTRACT_MEDIA_TYPES.docx };
    const headings = [{ level: 1, style: "heading 1", text: "Purpose" }];
    const ok = server(() => json(200, answer({ version: "1.1", fileName: docx.fileName, mediaType: docx.mediaType, metadata: { revision: 3, headings } })));
    const read = await ok.client.extract!(docx);
    expect(read.ok && read.result.metadata).toEqual({ revision: 3, headings });
    const bad = server(() => json(200, answer({ version: "1.1", metadata: { page_count: "two", toc: "none" } })));
    const dropped = await bad.client.extract!(FILE);
    expect(dropped.ok && dropped.result.text).toContain(SECRET_TEXT);
    expect(dropped.ok && dropped.result.metadata).toBeUndefined();
  });

  it("keeps the title, the headings and the entries that fit when an outline entry has no destination or is malformed", async () => {
    const toc = [
      { level: 1, title: "Introduction", page: 1 },
      { level: 1, title: "Outside link", page: null },
      { level: 2, title: "Broken", page: "two" },
      { level: 2, title: "Scope", page: 2 },
    ];
    const headings = [{ level: 1, style: "heading 1", text: "Purpose" }, { level: "x" }];
    const { client } = server(() => json(200, answer({ version: "1.1", metadata: { title: "XY-1234", has_toc: true, toc, headings } })));
    const outcome = await client.extract!(FILE);
    expect(outcome.ok && outcome.result.metadata).toEqual({
      title: "XY-1234",
      has_toc: true,
      toc: [toc[0], toc[1], toc[3]],
      headings: [headings[0]],
    });
  });

  it("refuses an answer that names a version other than 1, 1.1 or 1.2", async () => {
    for (const version of ["2", "1.3", "0"]) {
      const { client } = server(() => json(200, answer({ version })));
      expect(await client.extract!(FILE)).toMatchObject({ ok: false, code: "invalid_response" });
    }
  });

  it("sends a workbook under its own media type and reads a 1.2 answer, a sheet to a page with the sheets as the outline", async () => {
    const workbook = { ...FILE, fileName: "XY-1234_Stability.xlsx", mediaType: EXTRACT_MEDIA_TYPES.xlsx };
    const text = "[[page 1]]\n\n# Results\n\n| Batch | Assay |\n| --- | --- |\n| XY-1234-01 | 99.5 |";
    const metadata = { title: "XY-1234", page_count: 1, has_toc: true, toc: [{ level: 1, title: "Results", page: 1 }] };
    const { client, seen } = server(() => json(200, answer({ version: "1.2", fileName: workbook.fileName, mediaType: workbook.mediaType, pages: 1, text, images: [], charts: [], metadata })));
    const outcome = await client.extract!(workbook);
    expect(seen[0].body).toMatchObject({ contractVersion: "1", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    expect(outcome.ok && outcome.result).toMatchObject({ version: "1.2", pages: 1, text, metadata });
  });

  it("does not log the metadata", async () => {
    const { client, logs } = server(() => json(200, answer({ version: "1.1", metadata: { title: "SYNTHETIC-TITLE-ZEBRAFINCH" } })));
    await client.extract!(FILE);
    expect(JSON.stringify(logs)).not.toContain("ZEBRAFINCH");
  });

  it("reads a chart table as text or as rows", async () => {
    const { client } = server(() => json(200, answer({ charts: [{ title: "A", table: "Month\tAssay" }] })));
    expect(await client.extract!(FILE)).toMatchObject({ ok: true });
  });

  it("is unavailable with no origin, a bad origin or no identity token, and calls nothing", async () => {
    const fetchImpl = (async () => json(200, answer())) as unknown as typeof fetch;
    expect(await agentsClient({ baseUrl: null, fetchImpl, log: () => undefined }).extract!(FILE)).toEqual({ ok: false, code: "unavailable" });
    const noToken = server(() => json(200, answer()), {
      idToken: async () => {
        throw new Error("no credentials");
      },
    });
    expect(await noToken.client.extract!(FILE)).toEqual({ ok: false, code: "unavailable" });
    expect(noToken.seen).toHaveLength(0);
  });

  it("is unavailable when the request fails", async () => {
    const { client } = server(() => {
      throw new TypeError("fetch failed");
    });
    expect(await client.extract!(FILE)).toEqual({ ok: false, code: "unavailable" });
  });

  it("times out on its own deadline, and says aborted when the caller cancels", async () => {
    const slow = server(() => new Promise<Response>(() => undefined), { extractTimeoutMs: 20 });
    expect(await slow.client.extract!(FILE)).toEqual({ ok: false, code: "timeout" });
    const controller = new AbortController();
    const cancelled = server(() => new Promise<Response>(() => undefined));
    const pending = cancelled.client.extract!(FILE, { signal: controller.signal });
    controller.abort();
    expect(await pending).toEqual({ ok: false, code: "aborted" });
    expect(EXTRACT_TIMEOUT_MS).toBe(65_000);
    expect(EXTRACT_MAX_BYTES).toBe(20 * 1024 * 1024);
  });

  it("logs identifiers and counts only, never the file's name, bytes or text", async () => {
    const { client, logs } = server(() => json(200, answer()));
    await client.extract!(FILE);
    expect(logs).toEqual([expect.objectContaining({ at: "agents/client.extract", correlationId: "corr-extract-1", outcome: "done", pages: 2, images: 1, charts: 1 })]);
    const text = JSON.stringify(logs);
    for (const secret of [SECRET_TEXT, FILE.fileName, Buffer.from(FILE.bytes).toString("base64")]) expect(text).not.toContain(secret);
  });

  it("sends no Authorization header to a loopback origin", async () => {
    const seen: Seen[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), method: String(init?.method), headers: (init?.headers ?? {}) as Record<string, string>, body: {} });
      return json(200, answer());
    }) as typeof fetch;
    await agentsClient({ baseUrl: "http://127.0.0.1:8020", fetchImpl, log: () => undefined }).extract!(FILE);
    expect(seen[0].url).toBe("http://127.0.0.1:8020/extract");
    expect(seen[0].headers.Authorization).toBeUndefined();
  });
});
