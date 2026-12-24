import { describe, expect, it } from "vitest";
import { canAccessWith } from "@/lib/rbac";

describe("test runner", () => {
  it("resolves the @ alias into src/ and runs TypeScript", () => {
    expect(canAccessWith(["home"], "home")).toBe(true);
    expect(canAccessWith(["home"], "skills")).toBe(false);
  });
});
