import { Readable } from "node:stream";
import type { Storage } from "@google-cloud/storage";
import { HttpError } from "../errors";

// The only way code talks to the bucket. Keys are plain object names; every
// store builds them from validated segments (safeSegment) so a skill id or a
// file name can never climb out of its prefix.
export interface ObjectStore {
  uri(key: string): string;
  exists(key: string): Promise<boolean>;
  readBytes(key: string): Promise<Buffer | null>;
  // At most `limit` bytes within `timeoutMs`, or a 413 (asset_too_large) or a 504 (asset_timeout) the moment
  // either is passed; null when the object does not exist.
  readBounded(key: string, limit: number, timeoutMs: number): Promise<Buffer | null>;
  readText(key: string): Promise<string | null>;
  writeBytes(key: string, data: Uint8Array, contentType: string): Promise<string>;
  writeText(key: string, text: string, contentType: string): Promise<string>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  movePrefix(from: string, to: string): Promise<void>;
}

export function safeSegment(value: string): string {
  if (!value || value === "." || value === ".." || value.includes("/") || value.includes("\\")) {
    throw new HttpError(400, "invalid_path", "That name cannot be used in a storage path.");
  }
  return value;
}

// Reads a stream to its end, counting the bytes as they arrive: past the limit or the deadline the stream is
// destroyed at once, so an object is never held whole in memory before its size is known.
async function readWithin(stream: Readable, limit: number, timeoutMs: number): Promise<Buffer> {
  const timer = setTimeout(
    () => stream.destroy(new HttpError(504, "asset_timeout", "The file download timed out.")),
    timeoutMs,
  );
  const buffers: Buffer[] = [];
  let size = 0;
  try {
    for await (const value of stream) {
      const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += buffer.length;
      if (size > limit) throw new HttpError(413, "asset_too_large", "Source exceeds the download limit.");
      buffers.push(buffer);
    }
    return Buffer.concat(buffers);
  } finally {
    clearTimeout(timer);
    stream.destroy();
  }
}

export class GcsObjectStore implements ObjectStore {
  constructor(
    private readonly storage: Storage,
    private readonly bucket: string,
  ) {}

  private file(key: string) {
    return this.storage.bucket(this.bucket).file(key);
  }

  uri(key: string): string {
    return `gs://${this.bucket}/${key}`;
  }

  async exists(key: string): Promise<boolean> {
    const [exists] = await this.file(key).exists();
    return exists;
  }

  async readBytes(key: string): Promise<Buffer | null> {
    try {
      const [data] = await this.file(key).download();
      return data;
    } catch (error) {
      if ((error as { code?: number }).code === 404) return null;
      throw error;
    }
  }

  // The stored bytes as they are (no decompression), their CRC32C checked by the client on the way.
  async readBounded(key: string, limit: number, timeoutMs: number): Promise<Buffer | null> {
    try {
      const stream = this.file(key).createReadStream({ validation: "crc32c", decompress: false });
      return await readWithin(stream, limit, timeoutMs);
    } catch (error) {
      if ((error as { code?: unknown }).code === 404) return null;
      throw error;
    }
  }

  async readText(key: string): Promise<string | null> {
    const data = await this.readBytes(key);
    return data === null ? null : data.toString("utf8");
  }

  async writeBytes(key: string, data: Uint8Array, contentType: string): Promise<string> {
    await this.file(key).save(Buffer.from(data), { contentType, resumable: false });
    return this.uri(key);
  }

  writeText(key: string, text: string, contentType: string): Promise<string> {
    return this.writeBytes(key, Buffer.from(text, "utf8"), contentType);
  }

  async delete(key: string): Promise<void> {
    await this.file(key).delete({ ignoreNotFound: true });
  }

  async list(prefix: string): Promise<string[]> {
    const [files] = await this.storage.bucket(this.bucket).getFiles({ prefix });
    return files.map((file) => file.name);
  }

  // Copy then delete, object by object: Cloud Storage has no rename. Not
  // atomic; a failure part-way leaves both prefixes populated, which the
  // next move completes.
  async movePrefix(from: string, to: string): Promise<void> {
    if (from === to) return;
    for (const name of await this.list(from)) {
      const target = `${to}${name.slice(from.length)}`;
      await this.file(name).copy(this.file(target));
      await this.file(name).delete({ ignoreNotFound: true });
    }
  }
}

// Same contract in process memory: local development without credentials and
// every store test.
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, { data: Buffer; contentType: string }>();

  constructor(private readonly bucket = "memory") {}

  uri(key: string): string {
    return `gs://${this.bucket}/${key}`;
  }
  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }
  async readBytes(key: string): Promise<Buffer | null> {
    return this.objects.get(key)?.data ?? null;
  }
  async readBounded(key: string, limit: number, timeoutMs: number): Promise<Buffer | null> {
    const data = this.objects.get(key)?.data;
    return data ? readWithin(Readable.from([data]), limit, timeoutMs) : null;
  }
  async readText(key: string): Promise<string | null> {
    return this.objects.get(key)?.data.toString("utf8") ?? null;
  }
  async writeBytes(key: string, data: Uint8Array, contentType: string): Promise<string> {
    this.objects.set(key, { data: Buffer.from(data), contentType });
    return this.uri(key);
  }
  writeText(key: string, text: string, contentType: string): Promise<string> {
    return this.writeBytes(key, Buffer.from(text, "utf8"), contentType);
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
  async list(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((key) => key.startsWith(prefix));
  }
  async movePrefix(from: string, to: string): Promise<void> {
    if (from === to) return;
    for (const key of await this.list(from)) {
      const value = this.objects.get(key)!;
      this.objects.set(`${to}${key.slice(from.length)}`, value);
      this.objects.delete(key);
    }
  }
}
