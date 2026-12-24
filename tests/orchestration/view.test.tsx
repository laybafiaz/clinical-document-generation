import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrchestrationView } from "@/components/orchestration/OrchestrationView";
import { failureCopy, stateFor, type State } from "@/components/orchestration/OrchestrationPanel";
import { LEGEND, conditionLine, orchestrationView } from "@/components/orchestration/viewModel";
import { Plan } from "@/server/agents/plan";
import { cppPlan } from "../agents/planFixture";

const plan = () => Plan.parse(cppPlan());
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the orchestration view model", () => {
  it("groups the sections under the sub-agent that writes each, in outline order, and counts what each checks", () => {
    const view = orchestrationView(plan());
    expect(view.subAgents.map((sub) => [sub.name, sub.writes.map((section) => section.id), sub.checks])).toEqual([
      ["evidence_writer", ["background", "oral"], 0],
      ["table_reader", ["active"], 0],
      ["field_filler", ["route"], 0],
      ["quality_checker", [], 4],
    ]);
    expect(view.sections.map((section) => section.position)).toEqual([1, 2, 3, 4]);
    expect(view.skill.label).toBe("skill-xy-1234-cpp@1.0");
    expect(view.agent).toMatchObject({ name: "cpp_document", role: "orchestrator", app: "skill" });
  });

  it("names the sub-skill, the condition in words, the source count and what each section needs", () => {
    const sections = new Map(orchestrationView(plan()).sections.map((section) => [section.id, section]));
    expect(sections.get("oral")).toMatchObject({
      subSkill: "skill-xy-1234-pk@3.0",
      condition: 'Only when "Route of administration" is "oral" or "nasogastric"; decided by the author',
      sourceCount: 2,
      needsKeys: ["route"],
      missingKeys: [],
    });
    expect(sections.get("background")).toMatchObject({ subSkill: null, condition: null, sourceCount: 1, needsKeys: [] });
    expect(sections.get("active")).toMatchObject({ needsKeys: ["strength"], missingKeys: ["strength"] });
  });

  it("lists each need once, supplied or missing, with what it is for", () => {
    const view = orchestrationView(plan());
    expect(view.needs).toEqual([
      {
        key: "route",
        supplied: true,
        purposes: [
          'The value of "Route of administration"',
          'Decides whether "Oral exposure" is written (written only when it is "oral" or "nasogastric")',
        ],
      },
      { key: "strength", supplied: false, purposes: ['The table column read for "Active ingredient"'] },
    ]);
    expect(view.counts).toEqual({ sections: 4, subAgents: 4, needs: 2, unsupplied: 1, subSkills: 1 });
  });

  it("says who decides a condition the author does not, and names an unknown field by its id", () => {
    const byId = new Map();
    expect(conditionLine({ field: "s1", values: ["y"], decidedBy: "generation" }, byId)).toBe(
      'Only when "s1" is "y"; decided by generation',
    );
    expect(conditionLine({ field: "urgent", values: ["No", "Maybe", "Yes"], decidedBy: "skill" }, byId)).toBe(
      'Only when "urgent" is "No", "Maybe" or "Yes"; decided by the skill',
    );
    expect(conditionLine(null, byId)).toBeNull();
  });

  it("reports a key the needs list omits as missing, never as given", () => {
    const given = cppPlan();
    given.needs = [];
    const sections = orchestrationView(Plan.parse(given)).sections;
    expect(sections.find((section) => section.id === "active")?.missingKeys).toEqual(["strength"]);
  });

  it("lists a key the needs list omits as missing in the document's needs too, so the summary agrees", () => {
    const given = cppPlan();
    given.needs = given.needs.filter((need) => need.key !== "strength");
    const view = orchestrationView(Plan.parse(given));
    expect(view.sections.find((section) => section.id === "active")?.missingKeys).toEqual(["strength"]);
    expect(view.needs.find((need) => need.key === "strength")).toEqual({
      key: "strength",
      supplied: false,
      purposes: ['The table column read for "Active ingredient"'],
    });
    expect(view.counts).toMatchObject({ needs: 2, unsupplied: 1 });
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={Plan.parse(given)} />));
    expect(shown).toContain("1 missing");
    expect(shown).not.toContain("all supplied");
  });

  it("counts distinct sub-skills, not the sections they own", () => {
    const given = cppPlan();
    const owned = { skillId: "skill-xy-1234-pk", skillRev: "3.0", subSkill: true };
    given.sections = given.sections.map((section) => (section.id === "background" ? { ...section, ...owned } : section));
    const view = orchestrationView(Plan.parse(given));
    expect(view.sections.filter((section) => section.subSkill).length).toBe(2);
    expect(view.counts.subSkills).toBe(1);
    expect(text(renderToStaticMarkup(<OrchestrationView plan={Plan.parse(given)} />))).toContain("1 sub-skill ");
  });
});

describe("the orchestration view", () => {
  it("draws the skill, the document agent, the sub-agents and their sections, top-down", () => {
    const markup = renderToStaticMarkup(<OrchestrationView plan={plan()} />);
    const shown = text(markup);
    expect(markup).toContain('<h2 id="orch-title"');
    expect(shown).toContain("How this document is built");
    expect(shown.indexOf("Orchestration skill")).toBeLessThan(shown.indexOf("Document agent (orchestrator)"));
    expect(shown.indexOf("cpp_document")).toBeLessThan(shown.indexOf("evidence_writer"));
    expect(shown).toContain("skill-xy-1234-cpp@1.0");
    expect(shown).toContain("Writes 'cpp' documents from skill skill-xy-1234-cpp 1.0, section by section.");
    expect(shown).toContain("tool: search");
    expect(shown).toContain("tool: table");
    expect(shown).toContain("no model");
    expect(shown).toContain("sub-skill skill-xy-1234-pk@3.0");
    expect(shown).toContain('Only when "Route of administration" is "oral" or "nasogastric"; decided by the author');
    expect(shown).toContain("needs from you: strength (missing)");
    expect(shown).toContain("Checks 4 sections.");
    expect(markup).toContain('aria-label="Sections evidence_writer writes"');
    expect(markup).toMatch(/<ol[^>]*aria-label="Sections evidence_writer writes"/);
  });

  it("lists what the document needs from the author, as words, not colour alone", () => {
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} />));
    expect(shown).toContain("What this document needs from you");
    expect(shown).toMatch(/Supplied route/);
    expect(shown).toMatch(/Missing strength/);
  });

  it("carries the legend word for word", () => {
    const shown = text(renderToStaticMarkup(<OrchestrationView plan={plan()} />));
    expect(LEGEND.map((entry) => entry.term)).toEqual([
      "Orchestration skill",
      "Sub-skill",
      "Document agent (orchestrator)",
      "Sub-agent",
      "Tool",
      "Run",
    ]);
    for (const line of [
      "Orchestration skill: the published skill that defines this document type.",
      "Sub-skill: a skill that owns one section; the orchestration skill routes that section to it.",
      "Document agent (orchestrator): built from the skill; runs the sections in order and sends each to a sub-agent.",
      "Sub-agent: a reusable writer or checker.",
      "Tool: what a sub-agent reads from — search over your sources, or tables.",
      "Run: one generation of this document.",
    ]) {
      expect(shown).toContain(line);
    }
  });

  it("offers a table of each section and who writes and checks it", () => {
    const markup = renderToStaticMarkup(<OrchestrationView plan={plan()} initialMode="table" />);
    expect(markup).toContain("<table");
    expect(markup).toContain("<caption");
    expect(markup).toMatch(/<th scope="row"[^>]*>Oral exposure<\/th>/);
    const shown = text(markup);
    expect(shown).toContain("Written by");
    expect(shown).toContain("Checked by");
    expect(shown).toContain("strength (missing)");
    expect(markup).toContain('aria-pressed="true"');
  });

  it("says plainly when the agents are not configured", () => {
    expect(failureCopy("agents_not_configured", "x").title).toBe("The document agents are not connected here");
    expect(failureCopy("something_else", "The route's own words.").body).toBe("The route's own words.");
  });

  it("shows loading, never the last document's plan or failure, while another document's plan is read", () => {
    const ready: State = { kind: "ready", docId: "doc-A", plan: plan() };
    const failed: State = { kind: "failed", docId: "doc-A", code: "agents_timeout", message: "late" };
    expect(stateFor(ready, "doc-A")).toBe(ready);
    expect(stateFor(failed, "doc-A")).toBe(failed);
    expect(stateFor(ready, "doc-B")).toEqual({ kind: "loading" });
    expect(stateFor(failed, "doc-B")).toEqual({ kind: "loading" });
    expect(stateFor({ kind: "loading" }, "doc-B")).toEqual({ kind: "loading" });
  });
});
