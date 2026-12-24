import { expect, it, vi } from "vitest";
import { safeAssetPart, validateImage } from "@/server/knowledge/v2/assets";
it.each(["../secret.png", "%2e%2e%2fsecret.png", "https://foreign.invalid/image.png", "a\\b.png"])(
  "refuses asset traversal %s",
  (name) => expect(() => safeAssetPart(name)).toThrow(),
);
it("rejects text disguised as an image", () =>
  expect(() => validateImage(new Uint8Array([60, 115, 99]), "image/png")).toThrow());

it("checks membership before requesting bytes and refuses redirects", async () => {
  const { fetchPage } = await import("@/server/knowledge/v2/assets");
  const { synthetic } = await import("./synthetic");
  const user = { status: "active" } as never;
  const asset = vi.fn(
    async () => new Response(null, { status: 302, headers: { location: "https://foreign.invalid/private" } }),
  );
  const call = vi.fn(async (tool: string) =>
    tool === "documents" ? synthetic.documentsReply() : synthetic.readReply(),
  );
  const deps = { searchV2: { call, asset } } as never;
  await expect(fetchPage(deps, user, "synthetic-a", 99)).rejects.toMatchObject({ status: 404 });
  expect(asset).not.toHaveBeenCalled();
  await expect(fetchPage(deps, user, "synthetic-a", 1)).rejects.toMatchObject({ status: 502 });
  expect(asset).toHaveBeenCalledTimes(1);
});

function assetDeps(status = 200, type = "image/png") {
  const call = vi.fn(async (tool: string) =>
    tool === "documents"
      ? { ...synthetic.documentsReply(), documents: [{ ...synthetic.documentsReply().documents[0], page_count: 400 }] }
      : { ...synthetic.readReply(), html: '<figure data-figure="figure.png"></figure>' },
  );
  const asset = vi.fn(
    async () =>
      new Response(status === 304 ? null : type === "image/png" ? syntheticPageImage() : "not an image", {
        status,
        headers: { "content-type": type, etag: '\"image-1\"', "cache-control": "private, max-age=3600" },
      }),
  );
  return { call, asset, deps: { searchV2: { call, asset } } as never };
}
import { fetchPage, fetchFigure } from "@/server/knowledge/v2/assets";
import { synthetic, syntheticPageImage } from "./synthetic";
it("serves a figure with one catalog lookup and one asset call", async () => {
  const { deps, call, asset } = assetDeps();
  const reply = await fetchFigure(deps, { status: "active" } as never, "synthetic-a", "figure.png");
  expect(reply.status).toBe(200);
  expect(call.mock.calls).toEqual([["documents", { doc_ids: ["synthetic-a"] }, { signal: undefined }]]);
  expect(asset).toHaveBeenCalledTimes(1);
});
it("maps an unknown figure asset reply to 404 without scanning", async () => {
  const { deps, call, asset } = assetDeps(404);
  await expect(fetchFigure(deps, { status: "active" } as never, "synthetic-a", "unknown.png")).rejects.toMatchObject({
    status: 404,
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(asset).toHaveBeenCalledTimes(1);
});
it.each(["page", "figure"])("forwards conditional %s requests and returns private cached images", async (kind) => {
  for (const status of [200, 304]) {
    const { deps, call, asset } = assetDeps(status);
    const reply =
      kind === "page"
        ? await fetchPage(deps, { status: "active" } as never, "synthetic-a", 1, undefined, '\"image-1\"')
        : await fetchFigure(deps, { status: "active" } as never, "synthetic-a", "figure.png", undefined, '\"image-1\"');
    expect(reply.status).toBe(status);
    expect(reply.headers.get("etag")).toBe('\"image-1\"');
    expect(reply.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
    expect(asset.mock.calls[0]).toEqual([
      expect.stringMatching(/^\/v2\//),
      { signal: undefined, ifNoneMatch: '\"image-1\"' },
    ]);
    expect(call).toHaveBeenCalledTimes(1);
    expect((await reply.arrayBuffer()).byteLength).toBe(status === 304 ? 0 : syntheticPageImage().byteLength);
  }
});
it("refuses non-image upstream 200 replies", async () => {
  const { deps } = assetDeps(200, "text/html");
  await expect(fetchPage(deps, { status: "active" } as never, "synthetic-a", 1)).rejects.toMatchObject({ status: 502 });
});

it("builds a blank 600 by 800 PNG with complete compressed rows and valid chunk checksums", async () => {
  const { inflateSync } = await import("node:zlib");
  const png = Buffer.from(syntheticPageImage());
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const types: string[] = [];
  let compressed = Buffer.alloc(0);
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    types.push(type);
    const payload = png.subarray(offset + 8, offset + 8 + length);
    let crc = 0xffffffff;
    for (const byte of png.subarray(offset + 4, offset + 8 + length)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    expect(png.readUInt32BE(offset + 8 + length)).toBe((crc ^ 0xffffffff) >>> 0);
    if (type === "IHDR") {
      expect(payload.readUInt32BE(0)).toBe(600);
      expect(payload.readUInt32BE(4)).toBe(800);
      expect(payload[8]).toBe(8);
      expect(payload[9]).toBe(0);
    }
    if (type === "IDAT") compressed = Buffer.concat([compressed, payload]);
    offset += length + 12;
  }
  expect(types).toEqual(["IHDR", "IDAT", "IEND"]);
  const rows = inflateSync(compressed);
  expect(rows.length).toBe(601 * 800);
  for (let row = 0; row < 800; row++) {
    expect(rows[row * 601]).toBe(0);
    expect(rows.subarray(row * 601 + 1, (row + 1) * 601).every((b) => b === 255)).toBe(true);
  }
});
