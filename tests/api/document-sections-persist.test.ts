import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAdapter } from "@/lib/adapters";
import { mockAdapter } from "@/lib/adapters/mock";
import type { ModelAdapter } from "@/lib/adapters/types";
import { store } from "@/lib/store";
import type { Unit } from "@/lib/types";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { GET as listDocuments, POST as createDocument } from "../../src/app/api/documents/route";
import { DELETE as deleteDocument, GET as readDocument } from "../../src/app/api/documents/[id]/route";
import { POST as generate } from "../../src/app/api/documents/[id]/generate/route";
import { POST as unitAction } from "../../src/app/api/units/[unitId]/action/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;

// What a new revision or a cold start leaves: the canvas's memory is empty, the database is not.
function restart() {
  store.docs.clear();
  store.units.clear();
  store.skills.clear();
  store.deleted.clear();
}

beforeEach(async () => {
  restart();
  delete process.env.AGENTS_URL;
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "csr-persist",
      name: "CSR",
      owner: roster.maya.email,
      status: "published",
      sections: [
        { name: "Background", content: "Write the background." },
        { name: "Methods", content: "Write the methods." },
      ],
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
});
afterEach(() => {
  setDeps(undefined);
  vi.restoreAllMocks();
});

const sarah = () => roster.cookie(roster.sarah);
const at = (id: string) => ({ params: Promise.resolve({ id }) });

async function newDocument(sourceIds: string[] = []): Promise<string> {
  const created = await createDocument(
    request("/api/documents", "POST", sarah(), {
      skillId: "csr-persist",
      title: "Persisted CSR",
      sourceIds,
      modelId: "mock",
    }),
  );
  return (await created.json()).doc.id;
}

function act(unitId: string, body: Record<string, unknown>, cookie = sarah()) {
  return unitAction(request(`/api/units/${encodeURIComponent(unitId)}/action`, "POST", cookie, body), {
    params: Promise.resolve({ unitId: encodeURIComponent(unitId) }),
  });
}

async function open(id: string): Promise<{ status: number; units: Unit[] }> {
  const response = await readDocument(request(`/api/documents/${id}`, "GET", sarah()), at(id));
  return { status: response.status, units: response.status === 200 ? (await response.json()).units : [] };
}

describe("a document's sections outlive a restart", () => {
  it("brings back a filled section, and the sections never written as pending", async () => {
    const id = await newDocument();
    const unitId = `${id}:background`;
    const filled = await unitAction(
      request(`/api/units/${encodeURIComponent(unitId)}/action`, "POST", sarah(), {
        type: "FILL_PLACEHOLDER",
        after: "Forty patients were enrolled.",
      }),
      { params: Promise.resolve({ unitId: encodeURIComponent(unitId) }) },
    );
    expect(filled.status).toBe(200);

    restart();
    const { status, units } = await open(id);
    expect(status).toBe(200);
    expect(units.map((u) => [u.sectionId, u.status, u.contentMd])).toEqual([
      ["background", "FILLED_CITED", "Forty patients were enrolled."],
      ["methods", "PENDING", ""],
    ]);
  });

  it("saves every section a generation writes, in one write", async () => {
    const id = await newDocument(["protocol"]);
    const before = deps.db instanceof MemoryDatabase ? (deps.db.rows.get("document_unit_versions")?.length ?? 0) : 0;
    const response = await generate(
      request(`/api/documents/${id}/generate`, "POST", sarah(), { sectionIds: ["background", "methods"] }),
      at(id),
    );
    const stream = await response.text();
    expect(stream).toContain("event: done");

    const rows = (deps.db as MemoryDatabase).rows.get("document_unit_versions") ?? [];
    expect(rows.length - before).toBe(2);
    expect(new Set(rows.map((row) => String(row.written_at))).size).toBe(1);

    restart();
    const { units } = await open(id);
    expect(units).toHaveLength(2);
    for (const unit of units) {
      expect(unit.status).not.toBe("PENDING");
      expect(unit.version).toBe(1);
    }
  });

  it("rebuilds the list after a restart with the saved sections and the original creation time", async () => {
    const id = await newDocument();
    const unitId = `${id}:methods`;
    await unitAction(
      request(`/api/units/${encodeURIComponent(unitId)}/action`, "POST", sarah(), {
        type: "FILL_PLACEHOLDER",
        after: "Open-label, single arm.",
      }),
      { params: Promise.resolve({ unitId: encodeURIComponent(unitId) }) },
    );
    const createdAt = store.docs.get(id)?.createdAt;

    restart();
    const listed = await (await listDocuments(request("/api/documents", "GET", sarah()))).json();
    const entry = listed.documents.find((d: { doc: { id: string } }) => d.doc.id === id);
    expect(entry.statusCounts).toEqual({ FILLED_CITED: 1, PENDING: 1 });
    expect(entry.doc.createdAt).toBe(createdAt);
  });

  it("carries on from the saved version after a restart, so a change made then is what the next restart brings back", async () => {
    const id = await newDocument(["protocol"]);
    const unitId = `${id}:background`;
    await act(unitId, { type: "FILL_PLACEHOLDER", after: "Forty patients were enrolled." });

    restart();
    expect((await open(id)).units.find((u) => u.sectionId === "background")?.version).toBe(1);
    expect((await act(unitId, { type: "ACCEPT", expectedVersion: 1 })).status).toBe(200);
    const response = await generate(
      request(`/api/documents/${id}/generate`, "POST", sarah(), { sectionIds: ["methods"] }),
      at(id),
    );
    expect(await response.text()).toContain("event: done");

    restart();
    const { units } = await open(id);
    expect(units.find((u) => u.sectionId === "background")).toMatchObject({ status: "APPROVED", version: 2, approvedBy: roster.sarah.email });
    expect(units.find((u) => u.sectionId === "methods")).toMatchObject({ version: 1 });
    expect(units.find((u) => u.sectionId === "methods")?.status).not.toBe("PENDING");
  });
});

describe("deleting a document", () => {
  it("keeps it deleted after a restart", async () => {
    const id = await newDocument();
    const deleted = await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id));
    expect(deleted.status).toBe(200);
    expect((await deps.documents.list()).map((d) => d.id)).not.toContain(id);

    restart();
    const listed = await (await listDocuments(request("/api/documents", "GET", sarah()))).json();
    expect(listed.documents.map((d: { doc: { id: string } }) => d.doc.id)).not.toContain(id);
    expect((await open(id)).status).toBe(404);
  });

  it("records who deleted it on the document's audit trail", async () => {
    const id = await newDocument();
    await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id));
    const rows = (deps.db as MemoryDatabase).rows.get("document_versions") ?? [];
    const last = rows.filter((row) => row.id === id).at(-1)!;
    expect(last.status).toBe("deleted");
    expect(JSON.parse(String(last.audit)).at(-1)).toMatchObject({ action: "Deleted", who: roster.sarah.name });
  });

  // The list reads the saved rows, then the sections; a delete that lands in between must not be undone by the
  // list rebuilding the document from the row it read first.
  it("is not brought back by a list that read the document before the delete", async () => {
    const id = await newDocument();
    restart();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = deps.units.current.bind(deps.units);
    const units = vi.spyOn(deps.units, "current").mockImplementationOnce(async (ids) => {
      await gate;
      return read(ids);
    });
    const listing = listDocuments(request("/api/documents", "GET", sarah()));
    await until(() => units.mock.calls.length === 1);

    expect((await open(id)).status).toBe(200);
    expect((await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id))).status).toBe(200);
    release();

    const listed = await (await listing).json();
    expect(listed.documents.map((d: { doc: { id: string } }) => d.doc.id)).not.toContain(id);
    expect(store.docs.has(id)).toBe(false);
    expect((await open(id)).status).toBe(404);
  });

  it("is not brought back by a read of the document that began before the delete", async () => {
    const id = await newDocument();
    restart();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = deps.units.current.bind(deps.units);
    const units = vi.spyOn(deps.units, "current").mockImplementationOnce(async (ids) => {
      await gate;
      return read(ids);
    });
    const first = open(id);
    await until(() => units.mock.calls.length === 1);

    // A second read rebuilds it, and the delete removes it, while the first read waits on the sections.
    expect((await open(id)).status).toBe(200);
    expect((await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id))).status).toBe(200);
    release();

    expect((await first).status).toBe(404);
    expect(store.docs.has(id)).toBe(false);
  });
});

// The in-app drafter, with the methods section held until the test lets it go, so a person can act on the
// background section while the run is still going.
function holdMethods(): { release: () => void; restore: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held: ModelAdapter = {
    ...mockAdapter,
    async generate(args) {
      if (args.section.id === "methods") await gate;
      return mockAdapter.generate(args);
    },
  };
  const mode = process.env.MODEL_MODE;
  process.env.MODEL_MODE = "live";
  registerAdapter(held);
  return {
    release,
    restore: () => {
      registerAdapter(mockAdapter);
      if (mode === undefined) delete process.env.MODEL_MODE;
      else process.env.MODEL_MODE = mode;
    },
  };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
}

const unitRows = () => (deps.db as MemoryDatabase).rows.get("document_unit_versions") ?? [];

describe("a section a person acts on while a generation runs", () => {
  it("keeps an Accept made mid-run after the run ends and the service restarts", async () => {
    const id = await newDocument(["protocol"]);
    const unitId = `${id}:background`;
    const hold = holdMethods();
    try {
      const response = await generate(
        request(`/api/documents/${id}/generate`, "POST", sarah(), { sectionIds: ["background", "methods"] }),
        at(id),
      );
      await until(() => store.units.get(unitId)?.version === 1);
      const accepted = await act(unitId, { type: "ACCEPT", expectedVersion: 1 });
      expect(accepted.status).toBe(200);
      hold.release();
      expect(await response.text()).toContain("event: done");
    } finally {
      hold.restore();
    }

    restart();
    const { units } = await open(id);
    expect(units.find((u) => u.sectionId === "background")).toMatchObject({ status: "APPROVED", version: 2 });
    expect(units.find((u) => u.sectionId === "methods")?.status).not.toBe("PENDING");
  });

  it("writes nothing for a document deleted while its generation ran", async () => {
    const id = await newDocument(["protocol"]);
    const hold = holdMethods();
    try {
      const response = await generate(
        request(`/api/documents/${id}/generate`, "POST", sarah(), { sectionIds: ["background", "methods"] }),
        at(id),
      );
      await until(() => store.units.get(`${id}:background`)?.version === 1);
      expect((await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id))).status).toBe(200);
      hold.release();
      await response.text();
    } finally {
      hold.restore();
    }
    expect(unitRows().filter((row) => row.document_id === id)).toHaveLength(0);
  });
});

describe("who approved a section", () => {
  it("stamps the approver from the session, keeps it through a restart, and records the session user as the actor", async () => {
    const id = await newDocument();
    const unitId = `${id}:background`;
    await act(unitId, { type: "FILL_PLACEHOLDER", after: "Forty patients were enrolled." });
    const accepted = await act(unitId, { type: "ACCEPT", actor: "someone-else", approvedBy: "mallory@example.com", approvedAt: "2000-01-01" });
    expect(accepted.status).toBe(200);
    const { unit, event } = await accepted.json();
    expect(unit).toMatchObject({ status: "APPROVED", approvedBy: roster.sarah.email, approvedAt: unit.updatedAt });
    expect(event.actor).toBe(roster.sarah.email);

    restart();
    const { units } = await open(id);
    expect(units.find((u) => u.sectionId === "background")).toMatchObject({
      status: "APPROVED",
      contentMd: "Forty patients were enrolled.",
      approvedBy: roster.sarah.email,
      approvedAt: unit.updatedAt,
    });
  });

  it("clears the approver on a later override, and the cleared unit is what a restart brings back", async () => {
    const id = await newDocument();
    const unitId = `${id}:background`;
    await act(unitId, { type: "ACCEPT" });
    const overridden = await (await act(unitId, { type: "OVERRIDE_WRONG", after: "Thirty-nine patients." })).json();
    expect(overridden.unit.approvedBy).toBeUndefined();
    expect(overridden.unit.approvedAt).toBeUndefined();

    restart();
    const background = (await open(id)).units.find((u) => u.sectionId === "background")!;
    expect(background).toMatchObject({ status: "OVERRIDDEN", contentMd: "Thirty-nine patients." });
    expect(background.approvedBy).toBeUndefined();
    expect(background.approvedAt).toBeUndefined();
  });

  it("clears the approver on a flag and on a fill", async () => {
    const id = await newDocument();
    const unitId = `${id}:background`;
    await act(unitId, { type: "ACCEPT" });
    expect((await (await act(unitId, { type: "FLAG" })).json()).unit.approvedBy).toBeUndefined();
    await act(unitId, { type: "ACCEPT" });
    expect((await (await act(unitId, { type: "FILL_PLACEHOLDER", after: "Filled." })).json()).unit.approvedBy).toBeUndefined();
  });

  it("clears the approver on a regeneration, which keeps the previous content through a restart", async () => {
    const id = await newDocument(["protocol"]);
    const unitId = `${id}:background`;
    await act(unitId, { type: "FILL_PLACEHOLDER", after: "The first draft." });
    await act(unitId, { type: "ACCEPT" });
    const response = await generate(
      request(`/api/documents/${id}/generate`, "POST", sarah(), { sectionIds: ["background"], regenerate: true }),
      at(id),
    );
    expect(await response.text()).toContain("event: done");
    expect(store.units.get(unitId)?.approvedBy).toBeUndefined();

    restart();
    const background = (await open(id)).units.find((u) => u.sectionId === "background")!;
    expect(background.previousContentMd).toBe("The first draft.");
    expect(background.version).toBe(3);
    expect(background.status).not.toBe("APPROVED");
    expect(background.approvedBy).toBeUndefined();
    expect(background.approvedAt).toBeUndefined();
  });
});

describe("when the saved sections cannot be read", () => {
  it("answers 503 for the document and rebuilds it with its sections once the read works again", async () => {
    const id = await newDocument();
    await act(`${id}:background`, { type: "FILL_PLACEHOLDER", after: "Forty patients were enrolled." });
    restart();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const read = vi.spyOn(deps.units, "current").mockRejectedValueOnce(new Error("BigQuery unavailable"));

    expect((await open(id)).status).toBe(503);
    expect(store.docs.has(id)).toBe(false);

    read.mockRestore();
    const { status, units } = await open(id);
    expect(status).toBe(200);
    expect(units.find((u) => u.sectionId === "background")).toMatchObject({ status: "FILLED_CITED" });
  });

  it("leaves a document out of the list rather than listing it blank, and lists it once the read works", async () => {
    const id = await newDocument();
    await act(`${id}:methods`, { type: "FILL_PLACEHOLDER", after: "Open-label, single arm." });
    restart();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const read = vi.spyOn(deps.units, "current").mockRejectedValueOnce(new Error("BigQuery unavailable"));

    const first = await (await listDocuments(request("/api/documents", "GET", sarah()))).json();
    expect(first.documents.map((d: { doc: { id: string } }) => d.doc.id)).not.toContain(id);
    expect(store.docs.has(id)).toBe(false);

    read.mockRestore();
    const again = await (await listDocuments(request("/api/documents", "GET", sarah()))).json();
    expect(again.documents.find((d: { doc: { id: string } }) => d.doc.id === id).statusCounts).toEqual({ FILLED_CITED: 1, PENDING: 1 });
  });

  it("reads only the sections of the documents being rebuilt", async () => {
    const mine = await newDocument();
    restart();
    const read = vi.spyOn(deps.units, "current");
    await listDocuments(request("/api/documents", "GET", sarah()));
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][0]).toEqual([mine]);
  });
});

describe("deleting a document, when the delete cannot be recorded", () => {
  it("answers 503 and keeps the document", async () => {
    const id = await newDocument();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(deps.documents, "remove").mockRejectedValueOnce(new Error("BigQuery unavailable"));
    const response = await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id));
    expect(response.status).toBe(503);
    expect(store.docs.has(id)).toBe(true);
    expect((await deps.documents.list()).map((d) => d.id)).toContain(id);
  });

  it("writes the delete only over the row it read", async () => {
    const id = await newDocument();
    const current = await deps.documents.currentOf(id);
    const record = vi.spyOn(deps.documents, "record");
    await deleteDocument(request(`/api/documents/${id}`, "DELETE", sarah()), at(id));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][2]).toEqual(current?.writtenAt);
  });

  it("names the deleter by email when the name is blank", async () => {
    const blank = { ...roster.sarah, email: "blank.name@example.com", name: "   " };
    await deps.users.append(blank, "seed");
    const created = await createDocument(
      request("/api/documents", "POST", roster.cookie(blank), { skillId: "csr-persist", sourceIds: [], modelId: "mock" }),
    );
    const id = (await created.json()).doc.id;
    expect((await deleteDocument(request(`/api/documents/${id}`, "DELETE", roster.cookie(blank)), at(id))).status).toBe(200);
    const last = ((deps.db as MemoryDatabase).rows.get("document_versions") ?? []).filter((row) => row.id === id).at(-1)!;
    expect(JSON.parse(String(last.audit)).at(-1)).toMatchObject({ action: "Deleted", who: blank.email });
  });
});
