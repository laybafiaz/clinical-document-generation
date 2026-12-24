import { describe, expect, it } from "vitest";
import { LIMITS } from "@/server/agents/contract";
import { sectionPlans } from "@/server/agents/request";
import { sampleSectionHashes } from "@/server/skills/sample";
import { SUB_SKILL_NOTE, pinSubSkills, resolveSubSkills, subSkillExpectation, subSkillPrompt, type SkillLookup } from "@/server/skills/subSkills";
import { subSkillLinkProblem } from "@/lib/sectionKinds";
import { SkillRecord } from "@/shared/api/skills";

const MAYA = "maya.patel@example.com";
const OTHER = "someone.else@example.com";

const orchestrator = (sub: unknown = "pk-table", fields: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "nco",
    name: "Nonclinical Overview",
    owner: MAYA,
    sections: [
      { name: "Background", content: "**Expectation:** Summarise the programme." },
      { name: "PK table", content: "**Expectation:** Tabulate exposure.", metadata: { sub_skill: sub } },
    ],
    ...fields,
  });

const subSkill = (fields: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "pk-table",
    name: "PK Table",
    owner: MAYA,
    skill_type: "sub",
    kind: "Section",
    status: "draft",
    version: "0.3",
    description: "Writes the PK table.",
    instructions: "Cmax and AUC per dose.",
    sections: [{ name: "PK table", content: "**Expectation:** One row per dose, with Cmax and AUC." }],
    ...fields,
  });

// The current rows, and each skill's version history newest first (by default its current row alone).
const lookup = (current: SkillRecord[], history: Record<string, SkillRecord[]> = {}): SkillLookup => ({
  get: async (id) => current.find((record) => record.id === id),
  history: async (id) => (history[id] ?? current.filter((record) => record.id === id)).map((record) => ({ status: record.status, raw: JSON.stringify(record) })),
});

// A sub skill another owner published at 1.0, then opened 1.1 as a draft.
const revised = () => {
  const v1 = subSkill({ owner: OTHER, status: "published", version: "1.0" });
  const draft = subSkill({ owner: OTHER, status: "draft", version: "1.1", instructions: "Changed rules." });
  return lookup([draft], { "pk-table": [draft, v1] });
};

describe("resolveSubSkills on a test run", () => {
  it("routes the section to the creator's own draft sub skill, with its id, revision, heading and expectation", async () => {
    const routes = await resolveSubSkills(lookup([subSkill()]), orchestrator(), { test: true });
    expect([...routes.keys()]).toEqual(["pk-table"]);
    expect(routes.get("pk-table")).toEqual({
      skillId: "pk-table",
      skillRev: "0.3",
      name: "PK Table",
      heading: "2. PK table",
      expectation: "One row per dose, with Cmax and AUC.\n\nRules: Cmax and AUC per dose.",
    });
  });

  it("uses another owner's sub skill at its latest published version while a new version is a draft", async () => {
    expect((await resolveSubSkills(revised(), orchestrator(), { test: true })).get("pk-table")).toMatchObject({ skillRev: "1.0", expectation: expect.stringContaining("Cmax and AUC per dose.") });
  });

  it("refuses a broken link, naming the section, and never names a sub skill the creator cannot see", async () => {
    const unavailable = { status: 422, code: "sub_skill_unavailable", message: 'Section "2. PK table" names a sub skill that is not available to this skill.' };
    await expect(resolveSubSkills(lookup([]), orchestrator(), { test: true })).rejects.toMatchObject(unavailable);
    await expect(resolveSubSkills(lookup([subSkill({ owner: OTHER, name: "Secret Draft" })]), orchestrator(), { test: true })).rejects.toMatchObject(unavailable);
    await expect(resolveSubSkills(lookup([subSkill({ owner: OTHER, name: "Secret Draft", skill_type: "orchestration" })]), orchestrator(), { test: true })).rejects.toMatchObject(unavailable);
    await expect(resolveSubSkills(lookup([subSkill({ skill_type: "orchestration" })]), orchestrator(), { test: true })).rejects.toMatchObject({ code: "not_a_sub_skill" });
    await expect(resolveSubSkills(lookup([]), orchestrator("nco"), { test: true })).rejects.toMatchObject({ code: "sub_skill_invalid" });
    await expect(resolveSubSkills(lookup([]), orchestrator(42), { test: true })).rejects.toMatchObject({ code: "sub_skill_invalid" });
  });

  it("refuses the creator's own sub skill once archived", async () => {
    await expect(resolveSubSkills(lookup([subSkill({ status: "archived" })]), orchestrator(), { test: true })).rejects.toMatchObject({ code: "sub_skill_unavailable" });
  });

  it("looks each sub skill up once, however many sections name it", async () => {
    let gets = 0;
    const base = lookup([subSkill()]);
    const counting: SkillLookup = { ...base, get: async (id) => (gets++, base.get(id)) };
    const two = orchestrator("pk-table", {
      sections: [
        { name: "PK table", content: "**Expectation:** A.", metadata: { sub_skill: "pk-table" } },
        { name: "PK again", content: "**Expectation:** B.", metadata: { sub_skill: "pk-table" } },
      ],
    });
    expect((await resolveSubSkills(counting, two, { test: true })).size).toBe(2);
    expect(gets).toBe(1);
  });
});

describe("resolveSubSkills for a real document", () => {
  it("uses the version pinned when the orchestration skill was published, not a newer one", async () => {
    const v1 = subSkill({ owner: OTHER, status: "published", version: "1.0" });
    const v2 = subSkill({ owner: OTHER, status: "published", version: "2.0", instructions: "New rules." });
    const skills = lookup([v2], { "pk-table": [v2, v1] });
    const pinned = orchestrator("pk-table", { sub_skill_pins: { "pk-table": { skill_id: "pk-table", version: "1.0" } } });
    expect((await resolveSubSkills(skills, pinned, { test: false })).get("pk-table")).toMatchObject({ skillRev: "1.0", expectation: expect.stringContaining("Cmax and AUC per dose.") });
  });

  it("treats an unpinned link as unresolved even when a newer published sub skill exists", async () => {
    const v1 = subSkill({ owner: OTHER, status: "published", version: "1.0" });
    const v2 = subSkill({ owner: OTHER, status: "published", version: "2.0" });
    const skills = lookup([v2], { "pk-table": [v2, v1] });
    const routes = await resolveSubSkills(skills, orchestrator(), { test: false });
    expect(routes.get("pk-table")).toEqual({ note: SUB_SKILL_NOTE });
    const plan = sectionPlans(orchestrator(), [], "documentSources", routes).find((item) => item.id === "pk-table");
    expect(plan?.expectation).toBe('Write the "PK table" section from the named sources only.');
  });

  it("is unresolved when the pinned revision is gone from history", async () => {
    const v2 = subSkill({ owner: OTHER, status: "published", version: "2.0" });
    const pinned = orchestrator("pk-table", { sub_skill_pins: { "pk-table": { skill_id: "pk-table", version: "1.0" } } });
    expect((await resolveSubSkills(lookup([v2]), pinned, { test: false })).get("pk-table")).toEqual({ note: SUB_SKILL_NOTE });
  });

  it("falls back with one fixed note that names neither the link nor the sub skill, and never throws", async () => {
    const cases: [SkillLookup, unknown][] = [
      [lookup([subSkill()]), "pk-table"],
      [lookup([]), "pk-table"],
      [lookup([subSkill({ status: "published", version: "1.0", skill_type: "orchestration", name: "Secret" })]), "pk-table"],
      [lookup([]), "x".repeat(2100)],
      [lookup([]), "pk-table\nINJECTED"],
      [lookup([]), 42],
      [lookup([]), "nco"],
    ];
    for (const [skills, link] of cases) {
      const routes = await resolveSubSkills(skills, orchestrator(link), { test: false });
      expect(routes.get("pk-table")).toEqual({ note: SUB_SKILL_NOTE });
    }
  });

  it("refuses a sub skill that was archived, even at a pinned version", async () => {
    const v1 = subSkill({ owner: OTHER, status: "published", version: "1.0" });
    const archived = subSkill({ owner: OTHER, status: "archived", version: "1.0" });
    const pinned = orchestrator("pk-table", { sub_skill_pins: { "pk-table": { skill_id: "pk-table", version: "1.0" } } });
    expect((await resolveSubSkills(lookup([archived], { "pk-table": [archived, v1] }), pinned, { test: false })).get("pk-table")).toEqual({ note: SUB_SKILL_NOTE });
  });
});

describe("pinSubSkills", () => {
  it("records each routed section's latest published sub skill version", async () => {
    expect(await pinSubSkills(revised(), orchestrator())).toEqual({ "pk-table": { skill_id: "pk-table", version: "1.0" } });
    expect(await pinSubSkills(lookup([subSkill()]), orchestrator())).toEqual({});
  });
});

describe("a sub skill link when the skill is saved", () => {
  it("must be an id", () => {
    expect(subSkillLinkProblem({ sub_skill: "pk-table" })).toBeNull();
    expect(subSkillLinkProblem({})).toBeNull();
    expect(subSkillLinkProblem({ sub_skill: "pk\ntable" })).toContain("sub_skill must be a skill id");
    expect(subSkillLinkProblem({ sub_skill: "x".repeat(300) })).toContain("sub_skill must be a skill id");
    expect(subSkillLinkProblem({ sub_skill: 42 })).toContain("sub_skill must be a skill id");
  });
});

describe("subSkillExpectation", () => {
  it("falls back to the sub skill's purpose when it states no expectation", () => {
    expect(subSkillExpectation(subSkill({ sections: [], instructions: "" }))).toBe("Writes the PK table.");
  });
});

describe("sectionPlans with sub skills", () => {
  it("sends a routed section under its sub skill and from its expectation, and a fallback with its note", async () => {
    const routed = sectionPlans(orchestrator(), [], "documentSources", await resolveSubSkills(lookup([subSkill()]), orchestrator(), { test: true }));
    expect(routed[0]).not.toHaveProperty("skillId");
    expect(routed[1]).toMatchObject({ id: "pk-table", skillId: "pk-table", skillRev: "0.3", expectation: "One row per dose, with Cmax and AUC.\n\nRules: Cmax and AUC per dose." });

    // The section's details went to the sub skill, so without it the section is written from its heading alone.
    const noted = sectionPlans(orchestrator(), [], "documentSources", await resolveSubSkills(lookup([]), orchestrator(), { test: false }));
    expect(noted[1]).toMatchObject({ expectation: 'Write the "PK table" section from the named sources only.', note: SUB_SKILL_NOTE });
    expect(noted[1]).not.toHaveProperty("skillId");
  });

  it("caps the joined note at the contract's limit, so an oversized link never refuses the document", async () => {
    const long = orchestrator("x".repeat(2100), {
      sections: [
        { name: "Background", content: "**Expectation:** Summarise the programme." },
        { name: "PK table", content: `**Expectation:** Tabulate exposure.\n**Sources:** ${"Study report ".repeat(200)}`, metadata: { sub_skill: "x".repeat(2100) } },
      ],
    });
    const plans = sectionPlans(long, [], "documentSources", await resolveSubSkills(lookup([]), long, { test: false }));
    expect(String(plans[1].note).length).toBeLessThanOrEqual(LIMITS.note);
  });
});

describe("a routed section's generation hash", () => {
  it("changes when the sub skill's expectation changes, so the section shows as changed", async () => {
    const before = sampleSectionHashes(orchestrator(), await resolveSubSkills(lookup([subSkill()]), orchestrator(), { test: true }));
    const after = sampleSectionHashes(orchestrator(), await resolveSubSkills(lookup([subSkill({ instructions: "New rules." })]), orchestrator(), { test: true }));
    expect(after.get("pk-table")).not.toBe(before.get("pk-table"));
    expect(after.get("background")).toBe(before.get("background"));
  });
});

describe("subSkillPrompt", () => {
  it("tells the model which sections the sub skills write, and is empty without any", async () => {
    const routes = await resolveSubSkills(lookup([subSkill()]), orchestrator(), { test: true });
    expect(subSkillPrompt(routes)).toBe('Section "2. PK table" is written by the sub skill "PK Table" (version 0.3). For that section, follow it:\nOne row per dose, with Cmax and AUC.\n\nRules: Cmax and AUC per dose.');
    expect(subSkillPrompt(undefined)).toBe("");
  });
});
