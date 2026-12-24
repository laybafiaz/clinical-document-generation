import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DecisionItem } from "@/components/decisions/DecisionItem";
import { optionsFor, type Decision } from "@/lib/decisions";

// Synthetic: one decision for the invented product XY-1234, with no source.
const decision = (over: Partial<Decision> = {}): Decision => ({
  number: 1,
  key: "no_source:background",
  sectionId: "background",
  heading: "6. Background",
  reason: "no_source",
  reasonText: "No source covers this section.",
  detail: null,
  note: null,
  evidence: { citations: [], excerpts: [], sectionSources: [], documentSources: [] },
  options: optionsFor("no_source", undefined),
  default: "write_myself",
  answer: null,
  previous: null,
  open: true,
  ...over,
});

const fieldset = (item: Decision) => renderToStaticMarkup(<DecisionItem decision={item} choice={undefined} onChoose={() => {}} />).match(/<fieldset[^>]*>/)?.[0] ?? "";

describe("a decision's options", () => {
  it("can be chosen while the decision is open, and not once its answer holds", () => {
    expect(fieldset(decision())).not.toContain("disabled");
    const answered = decision({
      open: false,
      answer: { sectionId: "background", reason: "no_source", option: "retry", answeredBy: "sarah.chen@example.com", answeredAt: "2026-10-06T14:00:00.000Z" },
    });
    expect(fieldset(answered)).toContain("disabled");
  });
});
