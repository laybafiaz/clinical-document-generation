// A published version's template pin (server/render/templatePin.ts): the bytes copied under the version's prefix
// with their hash, kept when the draft later replaces or removes the file, carried across a new version and a
// restore, and checked before a real document uses them. Synthetic templates only.
import { describe, expect, it } from "vitest";
import { MemoryObjectStore } from "@/server/data/gcs";
import { pinnedTemplate, pinTemplate, publishedGuidance, sha256, templatePinOf, templatePinPath } from "@/server/render/templatePin";
import { applyUpdate, HELD_ON_RESTORE, restoreVersion, startNewVersion } from "@/server/skills/lifecycle";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { CSR_BODY, heading, p, templateDocx } from "./templateFixtures";

const NOW = new Date("2026-10-11T10:00:00.000Z");
const TEMPLATE = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };
const anchored = (key: string, index: number) => ({ template_anchor: { file_id: "t1", index, heading: key, key } });

const published = (extra: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id: "csr",
    name: "CSR Writer",
    owner: "maya.patel@example.com",
    status: "published",
    version: "1.0",
    files: [TEMPLATE],
    sections: [
      { name: "Introduction", content: "**Expectation:** Introduce XY-0001.", metadata: anchored("introduction", 0) },
      { name: "Safety", content: "**Expectation:** List the adverse events." },
    ],
    ...extra,
  });

async function store(bytes = templateDocx(CSR_BODY)) {
  const objects = new MemoryObjectStore();
  await objects.writeBytes(documentFilePath("csr", TEMPLATE.name), bytes, "application/octet-stream");
  return { objects, bytes };
}

describe("pinning the template when a version is published", () => {
  it("copies the template's bytes under the version's prefix and records the file id, the hash and the mapping", async () => {
    const { objects, bytes } = await store();
    const pins = await pinTemplate(objects, published(), NOW);
    expect(pins).toEqual({
      "1.0": {
        version: "1.0",
        file_id: "t1",
        sha256: sha256(bytes),
        size: bytes.byteLength,
        path: "skills/csr/versions/1.0/template.docx",
        pinned_at: NOW.toISOString(),
        // The confirmed anchor, and the heading the other section matches by name.
        anchors: { introduction: { index: 0, key: "introduction" }, safety: { index: 3, key: "safety" } },
      },
    });
    expect(new Uint8Array((await objects.readBytes(templatePinPath("csr", "1.0")))!)).toEqual(bytes);
    // The pin names no file: a tester of a later draft is never shown the creator's file names.
    expect(JSON.stringify(pins)).not.toContain("CSR Template");
  });

  it("records the owner's instruction-text setting with the pin", async () => {
    const { objects } = await store();
    const pins = await pinTemplate(objects, published({ instruction_text: "keep" }), NOW);
    expect(pins?.["1.0"].instruction_text).toBe("keep");
  });

  it("pins nothing for a skill without a readable Word template, and keeps the earlier versions' pins", async () => {
    const { objects } = await store(new Uint8Array([1, 2, 3]));
    const earlier = (await pinTemplate((await store()).objects, published(), NOW))!["1.0"];
    expect(await pinTemplate(objects, published({ version: "2.0", template_pins: { "1.0": earlier } }), NOW)).toEqual({ "1.0": earlier });
    expect(await pinTemplate(objects, published({ files: [] }), NOW)).toBeUndefined();
    expect(await pinTemplate(objects, published({ files: [{ ...TEMPLATE, name: "layout.pdf" }] }), NOW)).toBeUndefined();
  });

  it("pins the most recent Word template of several, never a tester's own", async () => {
    const { objects } = await store();
    const newer = templateDocx([heading(1, "Introduction"), p("BodyText", "[Insert]")]);
    await objects.writeBytes(documentFilePath("csr", "Newer.docx"), newer, "application/octet-stream");
    const files = [TEMPLATE, { ...TEMPLATE, id: "t2", name: "Newer.docx" }, { ...TEMPLATE, id: "t3", name: "Mine.docx", kind: "test-template", stage: "testing" }];
    const pins = await pinTemplate(objects, published({ files }), NOW);
    expect(pins?.["1.0"]).toMatchObject({ file_id: "t2", sha256: sha256(newer) });
  });
});

describe("a real document renders with its version's pinned template", () => {
  it("still has the published bytes after the draft replaces the file under the same name", async () => {
    const { objects, bytes } = await store();
    const record = published({ template_pins: await pinTemplate(objects, published(), NOW) });
    const draft = startNewVersion(record, "Maya Patel", NOW);
    expect(draft.template_pins?.["1.0"]).toBeDefined();
    // The draft's replacement overwrites documents/<name>, the path every version row names.
    await objects.writeBytes(documentFilePath("csr", TEMPLATE.name), templateDocx([heading(1, "Other")]), "application/octet-stream");
    const pinned = await pinnedTemplate(objects, draft, "1.0");
    expect(pinned.status).toBe("pinned");
    if (pinned.status !== "pinned") return;
    expect(pinned.pin.sha256).toBe(sha256(bytes));
    expect(pinned.map.anchors.map((anchor) => anchor.text)).toContain("Study Design");
  });

  it("reports a copy that is missing or is not the bytes pinned, and a version with no pin", async () => {
    const { objects } = await store();
    const record = published({ template_pins: await pinTemplate(objects, published(), NOW) });
    expect(await pinnedTemplate(objects, record, "2.0")).toEqual({ status: "none" });
    await objects.writeBytes(templatePinPath("csr", "1.0"), templateDocx([heading(1, "Tampered")]), "application/octet-stream");
    expect(await pinnedTemplate(objects, record, "1.0")).toMatchObject({ status: "unavailable", reason: "changed" });
    await objects.delete(templatePinPath("csr", "1.0"));
    expect(await pinnedTemplate(objects, record, "1.0")).toMatchObject({ status: "unavailable", reason: "missing" });
  });

  it("gives each section's guidance from the pinned template", async () => {
    const { objects } = await store();
    const record = published({ template_pins: await pinTemplate(objects, published(), NOW) });
    const guidance = await publishedGuidance(objects, record);
    expect(guidance.get("introduction")).toBe("Describe the background of the study and its rationale.");
    expect(guidance.get("safety")).toBe("Guidance: list every adverse event by preferred term.");
    expect((await publishedGuidance(objects, published())).size).toBe(0);
  });
});

describe("pins and the skill's lifecycle", () => {
  it("are kept by a restore, which never takes an earlier version's pins back", async () => {
    const { objects } = await store();
    const pins = await pinTemplate(objects, published(), NOW);
    const draft = startNewVersion(published({ template_pins: pins }), "Maya Patel", NOW);
    expect(HELD_ON_RESTORE.has("template_pins")).toBe(true);
    const restored = restoreVersion(draft, { ...published(), template_pins: {} }, 3);
    expect(restored.template_pins).toEqual(pins);
    expect(templatePinOf(restored, " 1.0 ")?.file_id).toBe("t1");
  });

  it("lets the owner set the instruction-text setting through an update, and counts it as a change to the skill", () => {
    const draft = published({ status: "draft", version: "1.1" });
    const updated = applyUpdate(draft, { instruction_text: "keep" });
    expect(updated.instruction_text).toBe("keep");
    expect(applyUpdate(updated, { instruction_text: "" }).instruction_text).toBe("");
    // An unknown stored value reads as unset.
    expect(SkillRecord.parse({ id: "x", instruction_text: "sideways" }).instruction_text).toBeUndefined();
  });
});
