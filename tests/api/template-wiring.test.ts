// The template pass wired through the service: publishing pins the template (B10), accepting the outline confirms
// the mapping (D2), the skill's detail lists what matches nothing, and a second detail read reads no template.
// Synthetic skills and templates only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { sha256, templatePinPath } from "@/server/render/templatePin";
import { forgetTemplateMaps } from "@/server/render/templateMapping";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { POST as decision } from "../../src/app/api/skills/[skillId]/decision/route";
import { POST as intake } from "../../src/app/api/skills/[skillId]/intake/route";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { POST as restore } from "../../src/app/api/skills/[skillId]/versions/[version]/restore/route";
import { CSR_BODY, heading, p, templateDocx } from "../render/templateFixtures";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const TEMPLATE = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
const bytes = templateDocx(CSR_BODY);

beforeEach(async () => {
  forgetTemplateMaps();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), now: () => new Date("2026-10-11T10:00:00.000Z") });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.objects.writeBytes(documentFilePath("csr", TEMPLATE.name), bytes, "application/octet-stream");
});
afterEach(() => setDeps(undefined));

const seed = (extra: Record<string, unknown>) =>
  deps.skills.append(
    SkillRecord.parse({
      id: "csr",
      name: "CSR Writer",
      owner: roster.maya.email,
      files: [TEMPLATE],
      sections: [{ name: "Introduction", content: "Introduce." }, { name: "Pharmacokinetics", content: "Summarise." }],
      ...extra,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );

describe("the template pass through the service", () => {
  it("pins the template when the skill is published", async () => {
    await seed({ status: "needs-review", testers: [{ email: roster.sarah.email, name: roster.sarah.name, status: "complete", verdict: "Passed" }] });
    const response = await decision(request("/api/skills/csr/decision", "POST", roster.cookie(roster.jordan), { decision: "publish" }), withParams({ skillId: "csr" }));
    expect(response.status).toBe(200);
    const stored = (await deps.skills.get("csr"))!;
    expect(stored.template_pins?.["1.0"]).toMatchObject({ file_id: "t1", sha256: sha256(bytes), path: templatePinPath("csr", "1.0") });
  });

  it("lists the unmapped sections on the skill's detail, and confirms the mapping on the outline's accept", async () => {
    await seed({ status: "draft" });
    const detail = await (await readSkill(request("/api/skills/csr", "GET", roster.cookie(roster.maya)), withParams({ skillId: "csr" }))).json();
    const outline = detail.intake.items.find((item: { id: string }) => item.id === "outline");
    expect(outline.status).toBe("proposed");
    expect(outline.proposal.value).toContain("not in the template: Pharmacokinetics");
    const accepted = await intake(request("/api/skills/csr/intake", "POST", roster.cookie(roster.maya), { item: "outline", decision: "confirmed" }), withParams({ skillId: "csr" }));
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).items.find((item: { id: string }) => item.id === "outline").status).toBe("satisfied");
    const stored = (await deps.skills.get("csr"))!;
    expect(stored.sections.map((section) => (section.metadata?.template_anchor as { index: number | null }).index)).toEqual([0, null]);
  });

  it("reads the template once: a second detail read performs no object read of it", async () => {
    await seed({ status: "draft" });
    const reads: string[] = [];
    const readBytes = deps.objects.readBytes.bind(deps.objects);
    const readText = deps.objects.readText.bind(deps.objects);
    deps.objects.readBytes = async (key) => (reads.push(key), readBytes(key));
    deps.objects.readText = async (key) => (reads.push(key), readText(key));
    const read = () => readSkill(request("/api/skills/csr", "GET", roster.cookie(roster.maya)), withParams({ skillId: "csr" }));
    expect((await read()).status).toBe(200);
    expect(reads.some((key) => key.includes("documents/") || key.includes("template-map"))).toBe(true);
    reads.length = 0;
    expect((await read()).status).toBe(200);
    expect(reads.filter((key) => key.includes("documents/") || key.includes("template-map"))).toEqual([]);
  });

  it("settles a template that matches every section one to one without an Accept", async () => {
    await deps.objects.writeBytes(documentFilePath("csr", TEMPLATE.name), templateDocx([heading(1, "Introduction"), p("BodyText", "[Insert]"), heading(1, "Pharmacokinetics"), p("BodyText", "[Insert]")]), "application/octet-stream");
    await seed({ status: "draft" });
    const detail = await (await readSkill(request("/api/skills/csr", "GET", roster.cookie(roster.maya)), withParams({ skillId: "csr" }))).json();
    const outline = detail.intake.items.find((item: { id: string }) => item.id === "outline");
    expect(outline.status).toBe("satisfied");
    expect(outline.value_summary).toContain("matched the template's headings; change it in the chat");
  });
});

describe("the template pass and the skill's history", () => {
  it("refuses a publish whose template cannot be kept, changing nothing", async () => {
    await seed({ status: "needs-review", testers: [{ email: roster.sarah.email, name: roster.sarah.name, status: "complete", verdict: "Passed" }] });
    const before = await deps.skills.history("csr");
    const writeBytes = deps.objects.writeBytes.bind(deps.objects);
    deps.objects.writeBytes = async (key, data, type) => {
      if (key.includes("/versions/")) throw new Error("synthetic store outage");
      return writeBytes(key, data, type);
    };
    const response = await decision(request("/api/skills/csr/decision", "POST", roster.cookie(roster.jordan), { decision: "publish" }), withParams({ skillId: "csr" }));
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("template_pin_failed");
    const stored = (await deps.skills.get("csr"))!;
    expect(stored.status).toBe("needs-review");
    expect(stored.template_pins).toBeUndefined();
    expect((await deps.skills.history("csr")).length).toBe(before.length);
  });

  it("reads the template again after a restore brings an earlier file id back over newer bytes", async () => {
    // Version 1: Introduction and Pharmacokinetics, the template t1 has no Pharmacokinetics heading.
    await seed({ status: "draft" });
    const read = async () => {
      const detail = await (await readSkill(request("/api/skills/csr", "GET", roster.cookie(roster.maya)), withParams({ skillId: "csr" }))).json();
      return detail.intake.items.find((item: { id: string }) => item.id === "outline").status as string;
    };
    expect(await read()).toBe("proposed");
    // Version 2: the file replaced under the same name by one that matches both sections.
    await deps.objects.writeBytes(documentFilePath("csr", TEMPLATE.name), templateDocx([heading(1, "Introduction"), p("BodyText", "[x]"), heading(1, "Pharmacokinetics"), p("BodyText", "[y]")]), "application/octet-stream");
    const current = (await deps.skills.get("csr"))!;
    await deps.skills.append({ ...current, files: [{ ...current.files[0], id: "t2" }] } as SkillRecord, [], { writeKind: "manual_save", createdBy: "" });
    expect(await read()).toBe("satisfied");
    // Restoring version 1 brings back the file id t1, now over the newer bytes.
    const restored = await restore(request("/api/skills/csr/versions/1/restore", "POST", roster.cookie(roster.maya)), withParams({ skillId: "csr", version: "1" }));
    expect(restored.status).toBe(200);
    expect((await deps.skills.get("csr"))!.files[0].id).toBe("t1");
    expect(await read()).toBe("satisfied");
  });
});
