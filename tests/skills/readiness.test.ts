// Pure-function readiness cases (the HTTP-level cases live in
// tests/api/skill-readiness.test.ts), plus direct numeric checks of the Beta
// posterior math, since that is the part most likely to silently drift.
import { describe, expect, it } from "vitest";
import {
  assess, betaQuantile, isStub, isStubMarker, kellyFraction, kellyWeights, MAX_SECTIONS, PRIORS, securityLevel,
} from "@/server/skills/readiness";

function sections(expectation: string, count = 4, sources = "", fallback = "") {
  const src = sources || "Module 4 nonclinical study reports; the plasma protein binding report.";
  const fb = fallback || "Omit the claim entirely and leave a visible placeholder naming the absent report.";
  return Array.from({ length: count }, (_, i) => {
    const index = i + 1;
    return {
      name: `Section ${index}`,
      content: `**Expectation:** ${expectation.replace("{index}", String(index))}\n**Sources:** ${src}\n**If missing:** ${fb}\n`,
    };
  });
}

const REAL = "A cross-study summary of topic {index} drawing every value from the study report tables, with species named and units carried through.";

describe("betaQuantile against reference values", () => {
  it("matches beta_quantile for representative (a, b, tail) inputs to 4 decimals", () => {
    expect(betaQuantile(1.0, 1.0, 0.05)).toBeCloseTo(0.05, 4);
    expect(betaQuantile(0.5, 0.5, 0.05)).toBeCloseTo(0.0061558297, 4);
    expect(betaQuantile(30.0, 1.0, 0.05)).toBeCloseTo(0.9049661471, 4);
    expect(betaQuantile(31.0, 1.0, 0.05)).toBeCloseTo(0.9078859401, 4);
    expect(betaQuantile(30.0, 2.0, 0.05)).toBeCloseTo(0.8559096087, 4);
    expect(betaQuantile(2.0, 30.0, 0.05)).toBeCloseTo(0.0115853159, 4);
    expect(betaQuantile(28.0, 4.0, 0.05)).toBeCloseTo(0.7684970249, 4);
  });
});

describe("kellyFraction and kellyWeights against reference values", () => {
  it("floors a negative edge at zero and matches kelly_fraction's worked values", () => {
    expect(kellyFraction(0.97, 24.0)).toBeCloseTo(0.96875, 4);
    expect(kellyFraction(0.5, 10.0)).toBeCloseTo(0.45, 4);
    expect(kellyFraction(0.4, 10.0)).toBeCloseTo(0.34, 4);
  });
  it("normalises the five PRIORS families' weights to reference values", () => {
    const weights = kellyWeights(PRIORS);
    expect(weights.structure).toBeCloseTo(0.335643135556518, 4);
    expect(weights.coverage).toBeCloseTo(0.2796304316442904, 4);
    expect(weights.sourcing).toBeCloseTo(0.16385159520716036, 4);
    expect(weights.verbatim).toBeCloseTo(0.11837736393821281, 4);
    expect(weights.fallback).toBeCloseTo(0.10249747365381841, 4);
  });
});

describe("securityLevel against reference values", () => {
  it("matches security_level's minimax composite for a mixed scenario at concentration 3.0 and 1.0", () => {
    const scores = { structure: 0.95, coverage: 0.4, sourcing: 0.85, verbatim: 0.9, fallback: 0.88 };
    const weights = { structure: 0.3, coverage: 0.25, sourcing: 0.2, verbatim: 0.15, fallback: 0.1 };
    expect(securityLevel(scores, weights, 3.0)).toBeCloseTo(0.5125000000000001, 4);
    expect(securityLevel(scores, weights, 1.0)).toBeCloseTo(0.778, 4);
  });
  it("matches security_level for a simple two-family split", () => {
    expect(securityLevel({ a: 0.5, b: 0.9 }, { a: 0.5, b: 0.5 }, 3.0)).toBeCloseTo(0.5, 4);
  });
});

describe("assess", () => {
  it("scores a skill with no sections as the least ready thing there is, not the most", () => {
    const nothing = assess([]);
    expect(nothing.opened).toBe(false);
    expect(nothing.score).toBeLessThan(1e-9);
    expect(nothing.gaps.map((gap) => gap.family)).toEqual(["coverage"]);
  });

  it("is ready on a complete definition and not ready on a placeholder one", () => {
    const ready = assess(sections(REAL), { verbatimText: "x" });
    expect(ready.opened).toBe(true);
    expect(ready.gaps).toEqual([]);
    expect(ready.score).toBeGreaterThanOrEqual(ready.threshold);

    const blank = assess(sections("[Content not yet specified]"));
    expect(blank.opened).toBe(false);
    expect(new Set(blank.gaps.map((gap) => gap.family))).toEqual(new Set(["coverage"]));
  });

  it("flags a stub as a gap although the field is not empty", () => {
    const stubbed = assess(sections("Content for Section {index}."));
    expect(stubbed.gaps.map((gap) => gap.family)).toEqual(["coverage", "coverage", "coverage", "coverage"]);
  });

  it("flags a restatement of the heading as a gap", () => {
    const echoed = assess(sections("Information on Section {index} and related data."));
    expect(new Set(echoed.gaps.map((gap) => gap.family))).toEqual(new Set(["coverage"]));
  });

  it("treats one sentence repeated across sections as describing none of them", () => {
    const same = assess(sections("What this section of the finished document must contain."));
    expect(same.gaps.length).toBe(4);
  });

  it("scores missing sources and fallback as separate families from coverage", () => {
    const noSources = assess([{ name: "Only", content: `**Expectation:** ${REAL.replace("{index}", "1")}` }]);
    const families = new Set(noSources.gaps.map((gap) => gap.family));
    expect(families.has("sourcing")).toBe(true);
    expect(families.has("fallback")).toBe(true);
    expect(families.has("coverage")).toBe(false);
  });

  it("leaves structure inactive until the questions are supplied", () => {
    const silent = assess(sections(REAL), { verbatimText: "x" });
    expect("structure" in silent.families).toBe(false);

    const asked = assess(sections(REAL), { verbatimText: "x", mustAsk: ["Metabolism - separate or combined?"] });
    expect(asked.opened).toBe(false);
    expect(asked.gaps.map((gap) => gap.family)).toEqual(["structure"]);
  });

  it("satisfies a structuring question carried in the instructions", () => {
    const asked = assess(sections(REAL), {
      instructions: "Always ask the author whether metabolism is separate or combined; never infer it.",
      verbatimText: "x",
      mustAsk: ["Metabolism - separate or combined?"],
    });
    expect(asked.opened).toBe(true);
    expect(asked.gaps).toEqual([]);
  });

  it("costs the section set more than coverage, and coverage more than sourcing", () => {
    const costs = Object.fromEntries(PRIORS.map((prior) => [prior.family, prior.costRatio]));
    expect(costs.structure).toBeGreaterThan(costs.coverage);
    expect(costs.coverage).toBeGreaterThan(costs.sourcing);
  });

  it("bounds a pathological body rather than scanning it forever, and still reports a coverage gap", () => {
    const huge = [{ name: "Padded", content: "x ".repeat(60_000) }];
    const report = assess(huge);
    expect(report.sections).toBe(1);
    expect(report.opened).toBe(false);
    expect(report.gaps.some((gap) => gap.family === "coverage")).toBe(true);
  });

  it("refuses an oversized outline rather than assessing it in part", () => {
    const atCap = assess(sections(REAL, MAX_SECTIONS), { verbatimText: "x" });
    expect(atCap.opened).toBe(true);

    const over = assess(sections(REAL, MAX_SECTIONS + 3), { verbatimText: "x" });
    expect(over.opened).toBe(false);
    expect(over.sections).toBe(MAX_SECTIONS + 3);
    const unchecked = over.gaps.filter((gap) => gap.family === "coverage" && gap.detail.includes("not checked"));
    expect(unchecked.length).toBe(1);
  }, 20_000);
});

describe("_is_stub (isStub)", () => {
  it("does not flag a real sentence that opens like a stub shape", () => {
    expect(isStub("Contents of the packet are audited before release each quarter.")).toBe(false);
    expect(isStub("Content for Brief Summary.")).toBe(true);
  });
});

describe("_is_stub_marker (isStubMarker)", () => {
  it("still recognises what it used to", () => {
    for (const stub of ["TBD", "todo", "  none . ", "N/A", "na", "Omit this section.", "skip the section"]) {
      expect(isStubMarker(stub), stub).toBe(true);
    }
    for (const real of [
      "None of the source reports carry a value for this parameter.",
      "Report plasma clearance for each species studied.",
    ]) {
      expect(isStubMarker(real), real).toBe(false);
    }
  });

  it("does not degrade on a long field (regression guard with a number in it)", () => {
    const hostile = `none${" ".repeat(16_000)}x`;
    const started = performance.now();
    expect(isStubMarker(hostile)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
