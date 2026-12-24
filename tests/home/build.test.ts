import { describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, type Deps } from "@/server/deps";
import { activityLabel, buildHome, formatVersion, meta } from "@/server/home/build";
import { SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";
import { seedRoster } from "../support/skills";

const docTypes = { id: "STRING", title: "STRING", kicker: "STRING", type: "STRING", skill_id: "STRING", skill_version: "STRING", status: "STRING", version: "FLOAT64", access: "STRING", owner: "STRING", updated_label: "STRING", read_only: "BOOL", bootstrapped: "BOOL", audit: "JSON", source_ids: "JSON", doc_gs_uri: "STRING", written_at: "TIMESTAMP" } as const;
const now = new Date("2026-10-01T14:30:00Z");

async function seeded(): Promise<{ deps: Deps; roster: Awaited<ReturnType<typeof seedRoster>> }> {
  const deps = makeDeps(testConfig(), new MemoryDatabase(), { now: () => now });
  const roster = await seedRoster(deps);
  const skill = (id: string, over: Record<string, unknown>) => SkillRecord.parse({ id, name: id, owner: roster.maya.email, kind: "Orchestrator", ...over });
  await deps.skills.append(skill("pub", { status: "published", eval_note: "8 / 8 passed", audit_trail: [{ at_iso: "2026-10-01T09:00:00Z", who: "Jordan Lee", text: "Published · pub" }] }), [], { writeKind: "x", createdBy: "" });
  await deps.skills.append(skill("drafty", { status: "draft", returned_by: "business-admin" }), [], { writeKind: "x", createdBy: "" });
  await deps.skills.append(skill("review", { status: "needs-review", suite_allowed: false, suite_ran_at: "Seeded", suite_note: "2 failed · disallowed" }), [], { writeKind: "x", createdBy: "" });
  await deps.skills.append(skill("archived", { status: "archived" }), [], { writeKind: "x", createdBy: "" });
  await deps.db.insert("document_versions", { id: "d1", title: "Malignancy", kicker: "k", type: "SRD", skill_id: "pub", skill_version: "1.0", status: "approved", version: 1, access: "a", owner: roster.sarah.email, updated_label: "u", read_only: false, bootstrapped: false, audit: JSON.stringify([{ at: "Yesterday 16:05", at_iso: "2026-09-30T16:05:00Z", who: "Sarah Chen", action: "Approved" }]), source_ids: "[]", doc_gs_uri: null, written_at: new Date(1) }, docTypes);
  await deps.db.insert("document_versions", { id: "d2", title: "Fatigue", kicker: "k", type: "SRD", skill_id: "pub", skill_version: "1.0", status: "draft", version: 0.1, access: "a", owner: roster.sarah.email, updated_label: "u", read_only: false, bootstrapped: false, audit: JSON.stringify([{ at: "Today 10:42", who: "Sarah Chen", action: "Created" }]), source_ids: "[]", doc_gs_uri: null, written_at: new Date(2) }, docTypes);
  return { deps, roster };
}

describe("home", () => {
  it("formats meta, versions and activity labels like the previous backend", () => {
    expect(meta("DocGen", "", " SRD ", "v1.0")).toBe("DocGen · SRD · v1.0");
    expect([1, 1.4, 0.1].map(formatVersion)).toEqual(["1.0", "1.4", "0.1"]);
    expect(activityLabel("2026-10-01T09:05:00Z", now)).toBe("Today 09:05");
    expect(activityLabel("2026-09-30T23:59:00Z", now)).toBe("Yesterday 23:59");
    expect(activityLabel("2026-09-01T08:00:00Z", now)).toBe("2026-09-01 08:00");
    expect(activityLabel("", now)).toBe("");
  });
  it("builds the document author's home from their documents and the published skills", async () => {
    const { deps, roster } = await seeded();
    const home = await buildHome(deps, roster.sarah);
    expect(home).toMatchObject({ persona: "document-creator", kicker: "Document Author · R&D content workspace", greeting: "Good afternoon, Sarah Chen", favorites: [] });
    expect(home.stats).toEqual([{ key: "documents_draft", label: "My Documents (draft)", value: 1 }, { key: "documents_complete", label: "My Documents (complete)", value: 1 }]);
    expect(home.skills).toEqual([{ id: "pub", name: "pub", meta: "Orchestrator · maya.patel@example.com", status: "published", blocked: false, testing_passed: false, returned_by: "", skill_type: "orchestration" }]);
    expect(home.documents?.map((d) => d.meta)).toEqual(["DocGen · SRD · v1.0 · pub", "DocGen · SRD · v0.1 · pub"]);
  });
  it("counts the skills creator's tiles, including rejected drafts", async () => {
    const { deps, roster } = await seeded();
    const home = await buildHome(deps, roster.maya);
    expect(Object.fromEntries(home.stats.map((s) => [s.key, s.value]))).toEqual({ skills_in_progress: 1, skills_mvp_review: 0, skills_mvp_complete: 0, skills_rejected: 1, skills_published: 1, skills_needs_review: 1 });
    expect(home.skills?.find((s) => s.id === "drafty")).toMatchObject({ returned_by: "business-admin", meta: "Orchestrator" });
    expect(home.skills?.find((s) => s.id === "pub")?.meta).toBe("Orchestrator · 8 / 8 passed");
  });
  it("gives the business administrator the publish queue counts, usage and activity, newest first", async () => {
    const { deps, roster } = await seeded();
    const home = await buildHome(deps, roster.jordan);
    expect(Object.fromEntries(home.stats.map((s) => [s.key, s.value]))).toEqual({ skills_pending_review: 1, skills_published: 1, skills_archived: 1, skill_usage: 1, audit_trail: 4 });
    expect(home.top_skills_usage).toEqual([{ skill_id: "pub", name: "pub", doc_count: 2, approved_count: 1 }]);
    expect(home.recent_activity?.map((a) => [a.at, a.who, a.text])).toEqual([
      ["Today 09:00", "Jordan Lee", "Published · pub"],
      ["Yesterday 16:05", "Sarah Chen", "Approved · Malignancy"],
      ["Today 10:42", "Sarah Chen", "Created · Fatigue"],
      ["Seeded", "Test Suite", "2 failed · disallowed · review"],
    ]);
    expect(home.skills?.map((s) => s.id)).toEqual(["archived", "drafty", "pub", "review"]);
  });
  it("gives the administrator the roster with counts and never reports anyone online", async () => {
    const { deps, roster } = await seeded();
    const home = await buildHome(deps, roster.alex);
    expect(Object.fromEntries(home.stats.map((s) => [s.key, s.value]))).toEqual({ pending_users: 0, active_users: 5, inactive_users: 0, user_report: 5, skill_usage: 1, audit_trail: 4 });
    expect(home.users?.map((u) => [u.name, u.skill_count, u.doc_count, u.is_online])).toEqual([["Alex Rivera", 0, 0, false], ["Jordan Lee", 0, 0, false], ["Maya Patel", 4, 0, false], ["Sam Nguyen", 0, 0, false], ["Sarah Chen", 0, 2, false]]);
  });
});
