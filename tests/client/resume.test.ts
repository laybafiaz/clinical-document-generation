import { describe, expect, it } from "vitest";
import { retrySections, sectionsFrom } from "@/lib/client/resume";

const ids = ["a", "b", "c", "d"];

describe("sectionsFrom", () => {
  it("asks for the pending section and everything after it, in skill order", () => {
    expect(sectionsFrom(ids, "c")).toEqual(["c", "d"]);
    expect(sectionsFrom(ids, "a")).toEqual(ids);
  });

  it("starts over when nothing, or something unknown, is named", () => {
    expect(sectionsFrom(ids, undefined)).toEqual(ids);
    expect(sectionsFrom(ids, "zz")).toEqual(ids);
  });

  it("does not hand back the caller's array", () => {
    expect(sectionsFrom(ids, undefined)).not.toBe(ids);
  });
});

describe("retrySections", () => {
  it("stays inside the sections the stopped run asked for", () => {
    expect(retrySections(ids, ["b", "d"], "b")).toEqual(["b", "d"]);
    expect(retrySections(ids, ["b", "d"], "d")).toEqual(["d"]);
  });

  it("retries the whole requested set when the stop named no section", () => {
    expect(retrySections(ids, ["b", "c"], undefined)).toEqual(["b", "c"]);
  });

  it("covers every section for a whole-document run, resuming at the pending one", () => {
    expect(retrySections(ids, undefined, "c")).toEqual(["c", "d"]);
    expect(retrySections(ids, undefined, undefined)).toEqual(ids);
  });

  it("keeps skill order and drops ids the skill no longer has", () => {
    expect(retrySections(ids, ["d", "gone", "a"], undefined)).toEqual(["a", "d"]);
  });
});
