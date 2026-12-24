import { describe, expect, it } from "vitest";
import { HttpError } from "@/server/errors";
import { heldLocks, withDocumentLock, withSkillLock } from "@/server/locks";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const BUSY = { status: 409, code: "skill_busy", message: "Another change to this skill is still running. Try again when it finishes." };

describe("withSkillLock", () => {
  it("refuses a second call for the same skill at once with 409 skill_busy, without running it", async () => {
    const gate = deferred<string>();
    let secondRan = false;
    const first = withSkillLock("s1", () => gate.promise);
    const second = withSkillLock("s1", async () => {
      secondRan = true;
      return "second";
    });

    await expect(second).rejects.toBeInstanceOf(HttpError);
    await expect(second).rejects.toMatchObject(BUSY);
    expect(secondRan).toBe(false);

    gate.resolve("first");
    await expect(first).resolves.toBe("first");
  });

  it("does not make different skills refuse each other", async () => {
    const gate = deferred<string>();
    const first = withSkillLock("a", () => gate.promise);
    await expect(withSkillLock("b", async () => "b")).resolves.toBe("b");
    gate.resolve("a");
    await expect(first).resolves.toBe("a");
  });

  it("releases the skill when the body rejects: refused while in flight, free once it settled", async () => {
    const gate = deferred<string>();
    const first = withSkillLock("s2", () => gate.promise);
    await expect(withSkillLock("s2", async () => "too early")).rejects.toMatchObject(BUSY);

    gate.reject(new Error("boom"));
    await expect(first).rejects.toThrow("boom");
    await expect(withSkillLock("s2", async () => "after")).resolves.toBe("after");
  });

  it("releases the skill when the body throws before returning a promise", async () => {
    await expect(
      withSkillLock("s3", () => {
        throw new Error("thrown");
      }),
    ).rejects.toThrow("thrown");
    await expect(withSkillLock("s3", async () => "after")).resolves.toBe("after");
  });

  it("holds no entry once every call has settled", async () => {
    const gate = deferred<void>();
    const running = withSkillLock("s4", () => gate.promise);
    expect(heldLocks()).toContain("skill:s4");
    gate.resolve();
    await running;
    await withSkillLock("s5", async () => {
      throw new Error("x");
    }).catch(() => undefined);
    expect(heldLocks()).toEqual([]);
  });
});

describe("withDocumentLock", () => {
  it("waits for the first call to finish, then runs the second, and does not block a skill lock", async () => {
    const gate = deferred<string>();
    const order: string[] = [];
    const first = withDocumentLock("doc-1", async () => {
      order.push("first-start");
      await gate.promise;
      order.push("first-end");
      return "first";
    });
    const second = withDocumentLock("doc-1", async () => {
      order.push("second");
      return "second";
    });
    await expect(withSkillLock("doc-1", async () => "skill")).resolves.toBe("skill");
    expect(order).toEqual(["first-start"]);
    gate.resolve("go");
    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("second");
    expect(order).toEqual(["first-start", "first-end", "second"]);
  });
});
