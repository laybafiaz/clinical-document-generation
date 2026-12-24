import { describe, expect, it } from "vitest";
import { versionLabel } from "@/lib/skillOptimize";

describe("versionLabel", () => {
  it("shows approved whole numbers as v1, drafts as v0.1 / v1.1, and older integer labels as Draft", () => {
    expect(versionLabel("1.0")).toBe("v1");
    expect(versionLabel("2.0")).toBe("v2");
    expect(versionLabel("0.1")).toBe("v0.1");
    expect(versionLabel("1.1")).toBe("v1.1");
    expect(versionLabel("01")).toBe("Draft 1");
    expect(versionLabel("1")).toBe("Draft 1");
    expect(versionLabel("")).toBe("Draft");
  });
});
