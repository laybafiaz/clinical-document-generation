import { HttpError } from "./errors";

export async function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HttpError(504, "timeout", "The request timed out.")), milliseconds);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Reads a request or response body, refusing bodies above maxBytes before
// buffering them, and never waiting more than deadlineMs for a slow sender.
export async function boundedBytes(
  source: Pick<Response, "body" | "headers">,
  maxBytes: number,
  deadlineMs = 10_000,
): Promise<Buffer> {
  const stated = Number(source.headers.get("content-length"));
  if (stated > maxBytes) {
    await source.body?.cancel();
    throw new HttpError(413, "payload_too_large", "The request exceeds the size limit.");
  }
  const reader = source.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let count = 0;
  const deadline = Date.now() + deadlineMs;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new HttpError(504, "timeout", "The request timed out.");
      const next = await withTimeout(reader.read(), remaining);
      if (next.done) break;
      count += next.value.byteLength;
      if (count > maxBytes) throw new HttpError(413, "payload_too_large", "The request exceeds the size limit.");
      chunks.push(next.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function boundedText(source: Pick<Response, "body" | "headers">, maxBytes: number): Promise<string> {
  return (await boundedBytes(source, maxBytes)).toString("utf8");
}
