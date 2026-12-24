import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { BenchmarkArtifacts, galleryCsp } from "@/server/benchmarks/artifacts";
const runId = "20261008T010000-abcdef123456";
const png = Buffer.from("synthetic image");
const html = Buffer.from(
  '<img src="page-assets/synthetic-page-051.png"><script>window.parent.document.body.innerHTML="bad"</script>',
);
function fixture(uri = `gs://synthetic-bucket/bench/${runId}/`) {
  const files = [
    { name: "gallery.html", body: html, content_type: "text/html" },
    { name: "page-assets/synthetic-page-051.png", body: png, content_type: "image/png" },
  ];
  const manifest = Buffer.from(
    JSON.stringify({
      run_id: runId,
      files: files.map((f) => ({
        name: f.name,
        sha256: createHash("sha256").update(f.body).digest("hex"),
        content_type: f.content_type,
        generation: 1,
      })),
    }),
  );
  const read = vi.fn(async (key: string) =>
    key.endsWith("manifest.json") ? manifest : (files.find((f) => key.endsWith(f.name))?.body ?? null),
  );
  return { read, service: new BenchmarkArtifacts("synthetic-bucket", async () => uri, read) };
}
it("test_artifact_traversal_refused", async () => {
  const { service, read } = fixture();
  for (const path of [
    "../gallery.html",
    "page-assets/../gallery.html",
    "%2e%2e/gallery.html",
    "gold.jsonl",
    "other.html",
    "page-assets/a.svg",
  ])
    await expect(service.read(runId, path)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});
it("test_uri_must_match_configured_bucket", async () => {
  for (const uri of [
    `gs://other/bench/${runId}/`,
    `gs://synthetic-bucket/parsed/${runId}/`,
    `gs://synthetic-bucket/bench/${runId}/extra/`,
  ]) {
    const { service, read } = fixture(uri);
    await expect(service.read(runId, "gallery.html")).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  }
});
it("test_png_requires_manifest_entry", async () => {
  const { service } = fixture();
  await expect(service.read(runId, "page-assets/missing.png")).rejects.toThrow();
  expect((await service.read(runId, "page-assets/synthetic-page-051.png")).body).toEqual(png);
});
it("test_gallery_sandbox_and_csp", async () => {
  const { service } = fixture();
  expect((await service.read(runId, "gallery.html")).body).toEqual(html);
  expect(galleryCsp).toContain("connect-src 'none'");
  expect(galleryCsp).toContain("sandbox allow-scripts");
});
it("refuses missing publication, changed generations and checksum mismatch", async () => {
  await expect(
    new BenchmarkArtifacts(
      "synthetic-bucket",
      async () => `gs://synthetic-bucket/bench/${runId}/`,
      async () => null,
    ).read(runId, "gallery.html"),
  ).rejects.toThrow();
  const { service, read } = fixture();
  read.mockImplementation(async (key) =>
    key.endsWith("manifest.json")
      ? Buffer.from(
          JSON.stringify({
            run_id: runId,
            files: [{ name: "gallery.html", sha256: "0".repeat(64), generation: 1, content_type: "text/html" }],
          }),
        )
      : html,
  );
  await expect(service.read(runId, "gallery.html")).rejects.toThrow();
});
it("assembles gallery images without relaxing sandbox or exposing object URLs", async () => {
  const { service } = fixture();
  const response = await service.read(runId, "gallery.html", true);
  expect(response.body.toString()).toContain(`src="data:image/png;base64,${png.toString("base64")}"`);
  expect(response.body.toString()).not.toContain('src="page-assets/');
});
it("pins object reads to published generations", async () => {
  const { service, read } = fixture();
  await service.read(runId, "gallery.html", true);
  expect(read).toHaveBeenCalledWith(`bench/${runId}/gallery.html`, 1);
  expect(read).toHaveBeenCalledWith(`bench/${runId}/page-assets/synthetic-page-051.png`, 1);
});
it("keeps images that a small gallery already embeds", async () => {
  const embedded = `data:image/png;base64,${Buffer.from("embedded page").toString("base64")}`;
  const small = Buffer.from(`<img src="${embedded}"><img src='page-assets/synthetic-page-051.png'>`);
  const files = [
    { name: "gallery.html", body: small, content_type: "text/html" },
    { name: "page-assets/synthetic-page-051.png", body: png, content_type: "image/png" },
  ];
  const manifest = Buffer.from(
    JSON.stringify({
      run_id: runId,
      files: files.map((f) => ({
        name: f.name,
        sha256: createHash("sha256").update(f.body).digest("hex"),
        content_type: f.content_type,
        generation: 1,
      })),
    }),
  );
  const read = vi.fn(async (key: string) =>
    key.endsWith("manifest.json") ? manifest : (files.find((f) => key.endsWith(f.name))?.body ?? null),
  );
  const service = new BenchmarkArtifacts("synthetic-bucket", async () => `gs://synthetic-bucket/bench/${runId}/`, read);
  const body = (await service.read(runId, "gallery.html", true)).body.toString();
  expect(body).toContain(`src="${embedded}"`);
  expect(body).toContain(`src="data:image/png;base64,${png.toString("base64")}"`);
  expect(body).not.toContain("undefined");
});
