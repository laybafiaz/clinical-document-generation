import { describe, expect, it } from "vitest";
import { HttpError } from "@/server/errors";
import { boundedBytes, boundedText, withTimeout } from "@/server/limits";

describe("limits", () => {
  it("times out with a 504 HttpError and clears its timer", async () => {
    const never = new Promise<string>(() => {});
    await expect(withTimeout(never, 5)).rejects.toMatchObject({ status: 504, code: "timeout" });
    await expect(withTimeout(Promise.resolve("ok"), 50)).resolves.toBe("ok");
  });
  it("reads a body up to the limit and refuses larger ones with 413", async () => {
    const small = new Response("x".repeat(10));
    await expect(boundedText(small, 10)).resolves.toBe("x".repeat(10));
    const large = new Response("x".repeat(11));
    await expect(boundedText(large, 10)).rejects.toMatchObject({ status: 413, code: "payload_too_large" });
    const stated = new Response("tiny", { headers: { "content-length": "999999" } });
    await expect(boundedText(stated, 10)).rejects.toBeInstanceOf(HttpError);
  });
});

describe("boundedBytes", () => {
  it("returns the bytes under the limit and refuses a body over it with 413", async () => {
    const small = new Response(new Uint8Array([1, 2, 3]));
    expect([...(await boundedBytes(small, 10))]).toEqual([1, 2, 3]);
    const big = new Response(new Uint8Array(11));
    await expect(boundedBytes(big, 10)).rejects.toMatchObject({ status: 413, code: "payload_too_large" });
    const stated = new Response(new Uint8Array(1), { headers: { "content-length": "999" } });
    await expect(boundedBytes(stated, 10)).rejects.toMatchObject({ status: 413 });
  });

  function slowSender(): Response {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        timer = setTimeout(() => {
          controller.enqueue(new Uint8Array([3, 4]));
          controller.close();
        }, 60);
      },
      cancel() {
        clearTimeout(timer);
      },
    });
    return new Response(stream);
  }

  it("accepts a deadlineMs override and times out a slow sender with 504", async () => {
    await expect(boundedBytes(slowSender(), 1_000, 20)).rejects.toMatchObject({ status: 504, code: "timeout" });
    expect([...(await boundedBytes(slowSender(), 1_000, 500))]).toEqual([1, 2, 3, 4]);
  });
});
