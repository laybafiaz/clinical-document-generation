import { nativeSources } from "../support/nativeSources";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { store } from "@/lib/store";
import { MemoryDatabase } from "@/server/data/memory";
import { ensureCanvasDocument } from "@/server/documents/canvasSkill";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { testConfig } from "../support/env";
import { DOCUMENT_ID_PATTERN, freshDocumentId } from "@/server/documents/ids";
import { GET as getDocument } from "../../src/app/api/documents/[id]/route";
import { request, seedRoster } from "../support/skills";

const LIBRARY_DOC = "demo-sample-handling";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  deps.searchV2 = nativeSources;
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({ id: "csr-synopsis", name: "CSR Synopsis", owner: roster.maya.email, status: "published" }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
});
afterEach(() => setDeps(undefined));

const create = (cookie: string, sourceIds: unknown[]) =>
  createDocument(
    request("/api/documents", "POST", cookie, {
      skillId: "csr-synopsis",
      title: "Week 40",
      sourceIds,
      modelId: "gemini-3.1-flash-lite",
    }),
  );

describe("POST /api/documents sources", () => {
  it("stores the Library documents chosen, on the document and on its saved row", async () => {
    const response = await create(roster.cookie(roster.sarah), [LIBRARY_DOC, LIBRARY_DOC]);
    expect(response.status).toBe(201);
    const { doc } = await response.json();
    expect(doc.sourceIds).toEqual([LIBRARY_DOC]);
    const saved = (await deps.documents.list()).find((row) => row.id === doc.id);
    expect(saved?.source_ids).toEqual([LIBRARY_DOC]);
  });

  it("keeps bundled demo sources beside Library documents", async () => {
    const response = await create(roster.cookie(roster.sarah), ["protocol", LIBRARY_DOC]);
    expect(response.status).toBe(201);
    expect((await response.json()).doc.sourceIds).toEqual(["protocol", LIBRARY_DOC]);
  });

  it("refuses a source the Library does not hold, by name, and creates nothing", async () => {
    const before = (await deps.documents.list()).length;
    const response = await create(roster.cookie(roster.sarah), [LIBRARY_DOC, "not-in-library"]);
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({
      code: "unknown_source",
      details: { docIds: ["not-in-library"] },
    });
    expect((await deps.documents.list()).length).toBe(before);
  });

  it("refuses a source that is not a string", async () => {
    const response = await create(roster.cookie(roster.sarah), [["protocol"]]);
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({ code: "invalid_source" });
  });

  it("creates a document with no sources, as before", async () => {
    const response = await create(roster.cookie(roster.sarah), []);
    expect(response.status).toBe(201);
    expect((await response.json()).doc.sourceIds).toEqual([]);
  });

  it("brings the sources back as chosen after a restart, and none as none", async () => {
    for (const chosen of [[LIBRARY_DOC], []]) {
      const { doc } = await (await create(roster.cookie(roster.sarah), chosen)).json();
      store.docs.delete(doc.id);
      const saved = (await deps.documents.list()).find((row) => row.id === doc.id);
      expect((await ensureCanvasDocument(saved!))?.sourceIds).toEqual(chosen);
    }
  });
});

describe("POST /api/documents instructions", () => {
  const AUTHOR = "Write for the XY-1234 CMC reviewers.\nKeep each section under a page.";
  const createWith = (cookie: string, instructions: unknown) =>
    createDocument(
      request("/api/documents", "POST", cookie, {
        skillId: "csr-synopsis",
        title: "Week 40",
        sourceIds: [LIBRARY_DOC],
        modelId: "gemini-3.1-flash-lite",
        instructions,
      }),
    );

  it("stores the author's instructions, trimmed, on the document and on its saved row", async () => {
    const response = await createWith(roster.cookie(roster.sarah), `  ${AUTHOR}  `);
    expect(response.status).toBe(201);
    const { doc } = await response.json();
    expect(doc.instructions).toBe(AUTHOR);
    expect(store.docs.get(doc.id)?.instructions).toBe(AUTHOR);
    const saved = (await deps.documents.list()).find((row) => row.id === doc.id);
    expect(saved?.instructions).toBe(AUTHOR);
  });

  it("brings the instructions back with the document after a restart", async () => {
    const { doc } = await (await createWith(roster.cookie(roster.sarah), AUTHOR)).json();
    store.docs.delete(doc.id);
    const saved = (await deps.documents.list()).find((row) => row.id === doc.id);
    const restored = await ensureCanvasDocument(saved!);
    expect(restored?.instructions).toBe(AUTHOR);
  });

  it("stores no instructions when none, or only whitespace, are given", async () => {
    for (const given of [undefined, "", "  \n\t "]) {
      const { doc } = await (await createWith(roster.cookie(roster.sarah), given)).json();
      expect(doc).not.toHaveProperty("instructions");
      const saved = (await deps.documents.list()).find((row) => row.id === doc.id);
      expect(saved).not.toHaveProperty("instructions");
    }
  });

  it("refuses instructions over 4,000 characters, naming the field and never the text, and creates nothing", async () => {
    const before = (await deps.documents.list()).length;
    const response = await createWith(roster.cookie(roster.sarah), `XY-1234 ${"y".repeat(4_000)}`);
    expect(response.status).toBe(422);
    const text = await response.text();
    expect(JSON.parse(text).error).toMatchObject({
      code: "instructions_too_long",
      details: { field: "instructions", max: 4_000 },
    });
    expect(text).not.toContain("XY-1234");
    expect((await deps.documents.list()).length).toBe(before);
  });

  it("refuses instructions with a control character or a line separator, and instructions that are not text", async () => {
    const separator = String.fromCharCode(0x2029);
    for (const bad of [
      "XY-1234\u0000",
      `XY-1234${separator}forged`,
      `${separator}XY-1234`,
      "XY-1234\r",
      "XY-1234\r\r\nb",
      null,
      ["XY-1234"],
      { text: "XY-1234" },
    ]) {
      const response = await createWith(roster.cookie(roster.sarah), bad);
      expect(response.status).toBe(422);
      const text = await response.text();
      expect(JSON.parse(text).error).toMatchObject({
        code: "invalid_instructions",
        details: { field: "instructions" },
      });
      expect(text).not.toContain("XY-1234");
    }
  });
});

describe("POST /api/documents ids", () => {
  const idOf = async (response: Response) => (await response.json()).doc.id as string;

  it("gives each document a unique random id", async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5; i++) ids.add(await idOf(await create(roster.cookie(roster.sarah), [])));
    expect(ids.size).toBe(5);
    for (const id of ids) expect(id).toMatch(DOCUMENT_ID_PATTERN);
  });

  it("does not reuse an id after a cold start, and the first document stays readable", async () => {
    const firstId = await idOf(await create(roster.cookie(roster.sarah), []));
    store.docs.clear();
    const secondId = await idOf(await create(roster.cookie(roster.sarah), []));
    expect(secondId).not.toBe(firstId);
    expect(await deps.documents.currentOf(firstId)).toBeDefined();
    const read = await getDocument(request(`/api/documents/${firstId}`, "GET", roster.cookie(roster.sarah)), {
      params: Promise.resolve({ id: firstId }),
    });
    expect(read.status).toBe(200);
  });

  it("regenerates when an id is already taken", async () => {
    const ids = ["doc-aaaaaaaaaaaa", "doc-aaaaaaaaaaaa", "doc-bbbbbbbbbbbb"];
    const id = await freshDocumentId(
      (candidate) => candidate === "doc-aaaaaaaaaaaa",
      () => ids.shift()!,
    );
    expect(id).toBe("doc-bbbbbbbbbbbb");
  });
});
