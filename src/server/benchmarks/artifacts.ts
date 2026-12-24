import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { Storage } from "@google-cloud/storage";
import { z } from "zod";
import { RunId } from "@/shared/api/benchmarks";
import { HttpError } from "../errors";
import { boundedBytes } from "../limits";
export const galleryCsp =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox allow-scripts";
const Entry = z.object({
  name: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  content_type: z.string(),
  generation: z.number().int().positive().safe(),
});
const Manifest = z.object({ run_id: RunId, files: z.array(Entry).max(5000) });
export type ArtifactRead = (key: string, generation?: number) => Promise<Buffer | null>;
export function objectReader(project: string, bucket: string): ArtifactRead {
  let storage: Storage;
  return async (key, generation) => {
    storage ??= new Storage({ projectId: project });
    const stream = storage
      .bucket(bucket)
      .file(key, generation ? { generation } : undefined)
      .createReadStream({ validation: "crc32c", decompress: false });
    try {
      return await boundedBytes(
        { body: Readable.toWeb(stream) as Response["body"], headers: new Headers() },
        12 * 1024 * 1024,
        30_000,
      );
    } catch (error) {
      if ((error as { code?: number }).code === 404) return null;
      throw error;
    } finally {
      stream.destroy();
    }
  };
}
function validPath(path: string): boolean {
  return (
    path === "gallery.html" ||
    path === "report.md" ||
    /^page-assets\/[A-Za-z0-9][A-Za-z0-9_.-]*-page-\d{3,}\.png$/.test(path)
  );
}
export class BenchmarkArtifacts {
  constructor(
    private bucket: string,
    private outputsUri: (id: string) => Promise<string | null>,
    private object: ArtifactRead,
  ) {}
  async read(runId: string, path: string, selfContained = false): Promise<{ body: Buffer; contentType: string }> {
    if (!RunId.safeParse(runId).success || !validPath(path))
      throw new HttpError(400, "invalid_artifact", "Invalid run artifact path.");
    if (!this.bucket || (await this.outputsUri(runId)) !== `gs://${this.bucket}/bench/${runId}/`)
      throw new HttpError(404, "artifact_missing", "Completed run artifacts are unavailable.");
    const prefix = `bench/${runId}/`;
    const raw = await this.object(prefix + "manifest.json");
    if (!raw || raw.length > 1024 * 1024)
      throw new HttpError(404, "artifact_missing", "Run publication is incomplete.");
    const manifest = Manifest.parse(JSON.parse(raw.toString("utf8")));
    if (manifest.run_id !== runId || new Set(manifest.files.map((f) => f.name)).size !== manifest.files.length)
      throw new HttpError(404, "artifact_missing", "Invalid run publication.");
    const load = async (name: string): Promise<{ body: Buffer; contentType: string }> => {
      const entry = manifest.files.find((f) => f.name === name);
      const type = name === "gallery.html" ? "text/html" : name === "report.md" ? "text/markdown" : "image/png";
      if (!validPath(name) || !entry || entry.content_type !== type)
        throw new HttpError(404, "artifact_missing", "Artifact is not published.");
      const body = await this.object(prefix + name, entry.generation);
      if (!body || body.length > 12 * 1024 * 1024 || createHash("sha256").update(body).digest("hex") !== entry.sha256)
        throw new HttpError(404, "artifact_missing", "Artifact integrity check failed.");
      return { body, contentType: type };
    };
    const artifact = await load(path);
    if (path !== "gallery.html" || !selfContained) return artifact;
    let html = artifact.body.toString("utf8");
    const names = [
      ...new Set([...html.matchAll(/<img\b[^>]*?\bsrc=(?:"([^"<>]+)"|'([^'<>]+)')/gi)].map((m) => m[1] ?? m[2])),
    ].filter((name) => !name.startsWith("data:image/png;base64,"));
    const replacements = new Map<string, string>();
    let size = artifact.body.length;
    for (let i = 0; i < names.length; i += 6) {
      await Promise.all(
        names.slice(i, i + 6).map(async (name) => {
          if (!name.startsWith("page-assets/"))
            throw new HttpError(404, "artifact_missing", "Unexpected gallery image.");
          const image = await load(name);
          size += image.body.length;
          if (size > 64 * 1024 * 1024)
            throw new HttpError(413, "gallery_too_large", "Gallery exceeds the viewing limit.");
          replacements.set(name, `data:image/png;base64,${image.body.toString("base64")}`);
        }),
      );
    }
    html = html.replace(/(<img\b[^>]*?\bsrc=)("([^"<>]+)"|'([^'<>]+)')/gi, (_, before, quoted, double, single) => {
      const inlined = replacements.get(double ?? single);
      return inlined ? `${before}"${inlined}"` : `${before}${quoted}`;
    });
    return { body: Buffer.from(html), contentType: "text/html" };
  }
}
