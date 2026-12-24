// A real document's Word export through the template renderer (GET /api/documents/:id/export?format=docx): written
// into the template its skill version was published with, in the house style when the version has none or its
// copy cannot be used, and refused to the same people as before. Synthetic skills and templates only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { unitsForDoc, upsertUnit } from "@/lib/store";
import type { Unit } from "@/lib/types";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { pinTemplate, templatePinPath } from "@/server/render/templatePin";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { GET as exportDocument } from "../../src/app/api/documents/[id]/export/route";
import { CSR_BODY, templateDocx } from "../render/templateFixtures";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const NOW = new Date("2026-10-11T10:00:00.000Z");
const TEMPLATE = { id: "t1", name: "CSR Template.docx", kind: "template", stage: "creation", uploaded_by: "maya.patel@example.com" };

const record = (id: string, extra: Record<string, unknown> = {}) =>
  SkillRecord.parse({
    id,
    name: "CSR Writer",
    owner: roster.maya.email,
    status: "published",
    version: "1.0",
    files: [TEMPLATE],
    sections: [
      { name: "Introduction", content: "**Expectation:** Introduce XY-0001." },
      { name: "Safety", content: "**Expectation:** List the adverse events." },
    ],
    ...extra,
  });

// A published skill, pinned to its template unless `pinned` is false.
async function publish(id: string, pinned = true): Promise<void> {
  await deps.objects.writeBytes(documentFilePath(id, TEMPLATE.name), templateDocx(CSR_BODY), "application/octet-stream");
  const skill = record(id);
  const template_pins = pinned ? await pinTemplate(deps.objects, skill, NOW) : undefined;
  await deps.skills.append(SkillRecord.parse({ ...skill, ...(template_pins ? { template_pins } : {}) }), [], { writeKind: "status_change", createdBy: "" });
}

async function create(skillId: string): Promise<string> {
  const created = await createDocument(request("/api/documents", "POST", roster.cookie(roster.sarah), { skillId, title: "Week 41", sourceIds: [], modelId: "gemini-3.1-flash-lite" }));
  expect(created.status).toBe(201);
  const { doc, units } = (await created.json()) as { doc: { id: string }; units: Unit[] };
  const introduction = units.find((unit) => unit.heading === "Introduction")!;
  upsertUnit({ ...introduction, status: "FILLED_CITED", contentMd: "XY-0001 enrolled 40 subjects (Protocol §3).", version: 1 });
  return doc.id;
}

const get = (id: string, cookie = roster.cookie(roster.sarah)) =>
  exportDocument(request(`/api/documents/${id}/export?format=docx`, "GET", cookie), { params: Promise.resolve({ id }) });

const documentOf = async (response: Response) => new TextDecoder().decode(unzipBounded(new Uint8Array(await response.arrayBuffer()))!["word/document.xml"]);

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), now: () => NOW });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

describe("a real document's Word export with a pinned template", () => {
  it("is written into the template its version was published with, instructions removed", async () => {
    await publish("csr-pinned");
    const id = await create("csr-pinned");
    const response = await get(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-document-template")).toBe("pinned");
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${id}.docx"`);
    const xml = await documentOf(response);
    expect(xml).toContain("Clinical Study Report Template");
    expect(xml).toContain("XY-0001 enrolled 40 subjects (Protocol §3).");
    expect(xml).not.toContain("Describe the background of the study");
    // A section not generated yet is the highlighted line, under its own heading.
    expect(xml).toContain("Not generated in this run.");
    const saved = (await deps.documents.list()).find((row) => row.id === id);
    expect(saved?.audit.map((entry) => entry.action)).toEqual(["Created", "Downloaded v0.1"]);
  });

  it("uses the pinned bytes after the draft replaces the template file", async () => {
    await publish("csr-replaced");
    const id = await create("csr-replaced");
    await deps.objects.writeBytes(documentFilePath("csr-replaced", TEMPLATE.name), templateDocx([]), "application/octet-stream");
    expect(await documentOf(await get(id))).toContain("Clinical Study Report Template");
  });

  it("keeps the instruction text when the owner's setting at publication says so", async () => {
    await deps.objects.writeBytes(documentFilePath("csr-keep", TEMPLATE.name), templateDocx(CSR_BODY), "application/octet-stream");
    const skill = record("csr-keep", { instruction_text: "keep" });
    await deps.skills.append(SkillRecord.parse({ ...skill, template_pins: await pinTemplate(deps.objects, skill, NOW) }), [], { writeKind: "status_change", createdBy: "" });
    const id = await create("csr-keep");
    expect(await documentOf(await get(id))).toContain("Describe the background of the study");
  });
});

describe("a real document's Word export without a usable template", () => {
  it("is written in the house style when the version has no pin", async () => {
    await publish("csr-plain", false);
    const response = await get(await create("csr-plain"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-document-template")).toBe("none");
    const xml = await documentOf(response);
    expect(xml).not.toContain("Clinical Study Report Template");
    expect(xml).toContain("XY-0001 enrolled 40 subjects");
  });

  it("is still exported, in the house style, when the pinned copy is missing", async () => {
    await publish("csr-missing");
    const id = await create("csr-missing");
    await deps.objects.delete(templatePinPath("csr-missing", "1.0"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await get(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-document-template")).toBe("unavailable");
    // One line, with a reason code and identifiers only.
    const lines = logged.mock.calls.map(([line]) => JSON.parse(String(line))).filter((line) => line.at === "documents.export.template");
    logged.mockRestore();
    expect(lines).toEqual([{ at: "documents.export.template", documentId: id, skillId: "csr-missing", version: "1.0", outcome: "house_style", reason: "missing" }]);
  });

  it("is refused to an author with no access to the document, as before", async () => {
    await publish("csr-private");
    const response = await get(await create("csr-private"), roster.cookie(roster.sam));
    expect(response.status).not.toBe(200);
  });
});

describe("a real document's Word export when the store or the units are not as expected", () => {
  it("answers in the house style, marked unavailable with one read_failed line, when the store fails to read the copy", async () => {
    await publish("csr-store");
    const id = await create("csr-store");
    const readBytes = deps.objects.readBytes.bind(deps.objects);
    deps.objects.readBytes = async (key) => {
      if (key === templatePinPath("csr-store", "1.0")) throw new Error("synthetic store outage");
      return readBytes(key);
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await get(id);
    const lines = logged.mock.calls.map(([line]) => JSON.parse(String(line))).filter((line) => line.at === "documents.export.template");
    logged.mockRestore();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-document-template")).toBe("unavailable");
    expect(lines).toEqual([{ at: "documents.export.template", documentId: id, skillId: "csr-store", version: "1.0", outcome: "house_style", reason: "read_failed" }]);
  });

  it("names a unit's sources on one line when its citations are not in its text, and adds nothing when they are", async () => {
    await publish("csr-cited");
    const id = await create("csr-cited");
    const units = unitsForDoc(id);
    const safety = units.find((unit) => unit.heading === "Safety")!;
    upsertUnit({ ...safety, status: "OVERRIDDEN", contentMd: "No serious adverse events were reported.", citations: [{ sourceId: "XY-0001-csr", locator: "Table 14.3" }], version: 1 });
    const introduction = units.find((unit) => unit.heading === "Introduction")!;
    upsertUnit({ ...introduction, status: "FILLED_CITED", contentMd: "XY-0001 enrolled 40 subjects (Protocol §3).", citations: [{ sourceId: "XY-0001-protocol", locator: "Protocol §3" }], version: 2 });
    const xml = await documentOf(await get(id));
    expect(xml).toContain("Sources: XY-0001-csr Table 14.3");
    expect(xml.match(/Sources: /g)).toHaveLength(1);
  });
});
