import { nativeSources } from "../support/nativeSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import type { DecisionsView } from "@/lib/decisions";
import { store, upsertUnit } from "@/lib/store";
import { unitFromAgent } from "@/server/documents/agentGeneration";
import { MAX_ANSWERS } from "@/server/documents/decisions";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { GET as getDecisions, POST as postDecisions } from "../../src/app/api/documents/[id]/decisions/route";
import { PUT as putAnswers } from "../../src/app/api/documents/[id]/answers/route";
import { GET as getQuestions } from "../../src/app/api/documents/[id]/questions/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

// Synthetic data only: the invented product XY-1234. No network: the units are placed in the store as the
// generate route would place the agents' units (unitFromAgent), with the agents' own phrases.

const LIBRARY_DOC = "demo-sample-handling";
const SECRET = "XY-1234 10 mg invented strength";

const SECTIONS = [
  {
    name: "Applicant",
    content: "**Expectation:** The applicant, as entered.",
    metadata: { kind: "input", input_key: "applicant_name" },
  },
  {
    name: "Urgent",
    content: "**Expectation:** Whether review is urgent.",
    metadata: { kind: "fixed", fixed_value: "No" },
  },
  {
    name: "Strength",
    content: "**Expectation:** The XY-1234 strength.",
    metadata: { kind: "input", input_key: "strength" },
  },
  {
    name: "Composition",
    content: "**Expectation:** The XY-1234 tablet composition.",
    metadata: { kind: "extract", table: "Table 1 Composition of XY-1234 tablets", column_input: "strength" },
  },
  {
    name: "Strength bridging",
    content: "**Expectation:** Bridge the XY-1234 strengths.",
    metadata: { applies_when: { field: "strength", one_of: ["10 mg"] } },
  },
  { name: "Background", content: "**Expectation:** The XY-1234 background." },
];

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let logs: string[];

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { now: () => new Date("2026-10-06T14:00:00.000Z") });
  roster = await seedRoster(deps);
  deps.searchV2 = nativeSources;
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "skill-xy-1234-cpp",
      name: "XY-1234 CPP",
      owner: roster.maya.email,
      status: "published",
      version: "1.0",
      document_type: "CPP",
      sections: SECTIONS,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
  logs = [];
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
  }
});
afterEach(() => {
  setDeps(undefined);
  vi.restoreAllMocks();
});

const UPDATED = "2026-10-06T13:00:00.000Z";

function place(id: string, sectionId: string, heading: string, contentMd: string, note: string, updatedAt = UPDATED) {
  const unit = unitFromAgent({ sectionId, heading, contentMd, status: "NEEDS_AUTHOR", note }, "1.0", id);
  upsertUnit({ ...unit, updatedAt });
}

// A draft that left three sections for the author: a missing input, a missing column input, and no source.
async function draftedDocument(cookie = roster.cookie(roster.sarah)): Promise<string> {
  const created = await createDocument(
    request("/api/documents", "POST", cookie, {
      skillId: "skill-xy-1234-cpp",
      title: "XY-1234 CPP",
      sourceIds: [LIBRARY_DOC],
      modelId: "mock",
    }),
  );
  expect(created.status).toBe(201);
  const id = ((await created.json()).doc as { id: string }).id;
  place(
    id,
    "strength",
    "3. Strength",
    "[placeholder: awaiting 3. Strength from the person creating this document]",
    "Input 'strength' was not provided. It is entered by a person and never looked up.",
  );
  place(
    id,
    "composition",
    "4. Composition",
    "[placeholder: awaiting strength, which picks the column of Table 1 Composition of XY-1234 tablets]",
    "Input 'strength' was not provided, so no column was read.",
  );
  place(
    id,
    "background",
    "6. Background",
    "[placeholder: no source in this document's packet covers 6. Background]",
    "Nothing was retrieved for this section, so no claim was written. The expectation on record is: The XY-1234 background.",
  );
  return id;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const read = (id: string, cookie: string) =>
  getDecisions(request(`/api/documents/${id}/decisions`, "GET", cookie), params(id));
const answer = (id: string, cookie: string, body: unknown) =>
  postDecisions(request(`/api/documents/${id}/decisions`, "POST", cookie, body), params(id));
const view = async (id: string) => (await (await read(id, roster.cookie(roster.sarah))).json()) as DecisionsView;

describe("GET /api/documents/:id/decisions", () => {
  it("numbers the sections left for the author in outline order, with reason, evidence, options and a default", async () => {
    const id = await draftedDocument();
    const response = await read(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(200);
    const decisions = (await response.json()) as DecisionsView;
    expect(decisions).toMatchObject({ documentId: id, total: 3, open: 3 });
    expect(
      decisions.decisions.map((item) => [item.number, item.sectionId, item.reason, item.inputKey ?? null]),
    ).toEqual([
      [1, "strength", "missing_input", "strength"],
      [2, "composition", "column_missing", "strength"],
      [3, "background", "no_source", null],
    ]);
    expect(decisions.decisions[2]).toMatchObject({
      key: "no_source:background",
      heading: "6. Background",
      default: "write_myself",
      answer: null,
      evidence: { citations: [], excerpts: [], documentSources: [LIBRARY_DOC] },
    });
    expect(decisions.decisions[2].options.map((option) => option.label)).toEqual([
      "Add a source",
      "Retry",
      "Mark not applicable",
      "I'll write it myself",
    ]);
  });

  it("needs a signed-in person who may see the document", async () => {
    const id = await draftedDocument();
    expect((await read(id, "")).status).toBe(401);
    expect((await read(id, roster.cookie(roster.sam))).status).toBe(404);
    expect((await read("doc-missing", roster.cookie(roster.sarah))).status).toBe(404);
    expect((await read(id, roster.cookie(roster.jordan))).status).toBe(200);
  });
});

describe("POST /api/documents/:id/decisions", () => {
  it("supplies a value through the answers, records each decision with who and when, and says what to redraft", async () => {
    const id = await draftedDocument();
    const response = await answer(id, roster.cookie(roster.sarah), {
      answers: [
        { number: 1, option: "supply_value", value: SECRET },
        { sectionId: "background", option: "not_applicable" },
      ],
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.applied).toEqual([
      {
        number: 1,
        sectionId: "strength",
        heading: "3. Strength",
        option: "supply_value",
        label: "Supply the value",
        value: SECRET,
      },
      {
        number: 3,
        sectionId: "background",
        heading: "6. Background",
        option: "not_applicable",
        label: "Mark not applicable",
      },
    ]);
    expect(result.unread).toEqual([]);
    expect(result.regenerate).toEqual(["strength", "composition", "strength-bridging"]);
    expect(result.decisions).toMatchObject({ total: 3, open: 1 });

    const row = (await deps.documents.currentOf(id))?.document;
    expect(row?.inputs?.answers).toEqual({ strength: SECRET });
    expect(row?.inputs?.answeredBy).toBe(roster.sarah.email);
    expect(row?.inputs?.decisions).toEqual({
      "missing_input:strength": {
        sectionId: "strength",
        reason: "missing_input",
        option: "supply_value",
        value: SECRET,
        answeredBy: roster.sarah.email,
        answeredAt: "2026-10-06T14:00:00.000Z",
        unitUpdatedAt: UPDATED,
      },
      "no_source:background": {
        sectionId: "background",
        reason: "no_source",
        option: "not_applicable",
        answeredBy: roster.sarah.email,
        answeredAt: "2026-10-06T14:00:00.000Z",
        unitUpdatedAt: UPDATED,
      },
    });
    expect(row?.audit.map((entry) => [entry.who, entry.action])).toEqual([
      expect.anything(),
      ["Sarah Chen", 'Decided "Supply the value" for "3. Strength"'],
      ["Sarah Chen", 'Decided "Mark not applicable" for "6. Background"'],
    ]);

    // Not applicable is the person's decision on record; the section stays with the author, noted.
    const background = store.units.get(`${id}:background`);
    expect(background?.status).toBe("NEEDS_AUTHOR");
    expect(background?.note).toContain("Decision: marked not applicable by Sarah Chen on 2026-10-06");
    expect(store.units.get(`${id}:strength`)?.status).toBe("NEEDS_AUTHOR");
  });

  it("does not ask the same question twice, and asks again after a redraft that leaves it", async () => {
    const id = await draftedDocument();
    const retried = await (
      await answer(id, roster.cookie(roster.sarah), { answers: [{ number: 3, option: "retry" }] })
    ).json();
    expect(retried.regenerate).toEqual(["background"]);
    expect((await view(id)).decisions[2]).toMatchObject({ open: false, answer: { option: "retry" } });

    // The redraft found nothing either: the question is open again, showing what was answered last time.
    place(
      id,
      "background",
      "6. Background",
      "[placeholder: no source in this document's packet covers 6. Background]",
      "",
      "2026-10-06T15:00:00.000Z",
    );
    expect((await view(id)).decisions[2]).toMatchObject({ open: true, answer: null, previous: { option: "retry" } });

    // "I'll write it myself" holds through a redraft.
    await answer(id, roster.cookie(roster.sarah), { answers: [{ number: 3, option: "write_myself" }] });
    place(
      id,
      "background",
      "6. Background",
      "[placeholder: no source in this document's packet covers 6. Background]",
      "",
      "2026-10-06T16:00:00.000Z",
    );
    expect((await view(id)).decisions[2]).toMatchObject({ open: false, answer: { option: "write_myself" } });
    expect(store.units.get(`${id}:background`)?.status).toBe("NEEDS_AUTHOR");
  });

  it("returns what it cannot apply as unread with the reason, and applies the rest", async () => {
    const id = await draftedDocument();
    const result = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: [
          { number: 9, option: "retry" },
          { sectionId: "applicant", option: "retry" },
          { number: 1, sectionId: "background", option: "write_myself" },
          { number: 1, option: "retry" },
          { number: 2, option: "supply_value" },
          { number: 3, option: "retry" },
          { sectionId: "background", option: "not_applicable" },
        ],
      })
    ).json();
    expect(result.unread.map((item: { reason: string }) => item.reason)).toEqual([
      "unknown_number",
      "unknown_section",
      "number_section_mismatch",
      "option_not_offered",
      "value_missing",
      "answered_twice",
      "answered_twice",
    ]);
    expect(result.applied).toEqual([]);
    expect(result.regenerate).toEqual([]);
    // Nothing applied, nothing written.
    expect((await deps.documents.currentOf(id))?.document.inputs).toBeNull();

    const long = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: [{ number: 2, option: "supply_value", value: "x".repeat(4_001) }],
      })
    ).json();
    expect(long.unread.map((item: { reason: string }) => item.reason)).toEqual(["value_too_long"]);
    expect(JSON.stringify(long)).not.toContain("x".repeat(100));
  });

  it("does not apply two different values for one input key", async () => {
    const id = await draftedDocument();
    const result = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: [
          { number: 1, option: "supply_value", value: "5 mg" },
          { number: 2, option: "supply_value", value: "10 mg" },
          { number: 3, option: "retry" },
        ],
      })
    ).json();
    expect(result.applied.map((item: { number: number }) => item.number)).toEqual([3]);
    expect(result.unread.map((item: { number: number; reason: string }) => [item.number, item.reason])).toEqual([
      [1, "answered_twice"],
      [2, "answered_twice"],
    ]);
    const row = (await deps.documents.currentOf(id))?.document;
    expect(row?.inputs?.answers).toEqual({});
    expect(row?.inputs?.answeredBy).toBe("");
  });

  it("refuses a body of the wrong shape or over the limit", async () => {
    const id = await draftedDocument();
    const status = async (body: unknown) => (await answer(id, roster.cookie(roster.sarah), body)).status;
    expect(await status([])).toBe(400);
    expect(await status({ answers: "1. retry" })).toBe(400);
    expect(await status({ answers: [{ option: "retry" }] })).toBe(400);
    expect(await status({ answers: [{ number: 0, option: "retry" }] })).toBe(400);
    expect(await status({ answers: [{ number: 1.5, option: "retry" }] })).toBe(400);
    expect(await status({ answers: [{ number: 1, option: "approve" }] })).toBe(400);
    expect(await status({ answers: [{ number: 1, option: "supply_value", value: 10 }] })).toBe(422);
    const many = await answer(id, roster.cookie(roster.sarah), {
      answers: Array.from({ length: MAX_ANSWERS + 1 }, () => ({ number: 3, option: "retry" })),
    });
    expect(many.status).toBe(422);
    expect((await many.json()).error).toMatchObject({ code: "too_many_answers", details: { max: MAX_ANSWERS } });
    expect((await deps.documents.currentOf(id))?.document.inputs).toBeNull();
  });

  it("needs docgen.generate, the document's owner and the application's origin", async () => {
    const id = await draftedDocument();
    const body = { answers: [{ number: 3, option: "not_applicable" }] };
    expect((await answer(id, "", body)).status).toBe(401);
    expect((await answer(id, roster.cookie(roster.maya), body)).status).toBe(403);
    expect((await answer(id, roster.cookie(roster.sam), body)).status).toBe(404);
    const crossSite = new Request(`http://localhost:3001/api/documents/${id}/decisions`, {
      method: "POST",
      headers: {
        cookie: roster.cookie(roster.sarah),
        origin: "https://elsewhere.example",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect((await postDecisions(crossSite, params(id))).status).toBe(403);
    expect((await deps.documents.currentOf(id))?.document.inputs).toBeNull();
    expect(store.units.get(`${id}:background`)?.note).not.toContain("Decision:");
  });

  it("keeps the decisions when the answers are saved after them", async () => {
    const id = await draftedDocument();
    await answer(id, roster.cookie(roster.sarah), { answers: [{ number: 3, option: "not_applicable" }] });
    const put = await putAnswers(
      request(`/api/documents/${id}/answers`, "PUT", roster.cookie(roster.sarah), {
        answers: { applicant_name: "XY Ltd" },
      }),
      params(id),
    );
    expect(put.status).toBe(200);
    expect(Object.keys((await deps.documents.currentOf(id))?.document.inputs?.decisions ?? {})).toEqual([
      "no_source:background",
    ]);
  });

  it("does not answer a decision again while its answer holds, and takes a new answer once a redraft reopens it", async () => {
    const id = await draftedDocument();
    await answer(id, roster.cookie(roster.sarah), {
      answers: [
        { number: 3, option: "retry" },
        { number: 2, option: "not_applicable" },
      ],
    });
    const before = (await deps.documents.currentOf(id))?.document;
    const again = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: [
          { number: 3, option: "write_myself" },
          { sectionId: "composition", option: "write_myself" },
        ],
      })
    ).json();
    expect(again.applied).toEqual([]);
    expect(again.regenerate).toEqual([]);
    expect(again.unread.map((item: { number: number; reason: string }) => [item.number, item.reason])).toEqual([
      [3, "already_answered"],
      [2, "already_answered"],
    ]);
    const after = (await deps.documents.currentOf(id))?.document;
    expect(after?.audit).toEqual(before?.audit);
    expect(after?.inputs?.decisions).toEqual(before?.inputs?.decisions);

    // The redraft leaves the same question: the retried decision is open again and takes an answer.
    place(
      id,
      "background",
      "6. Background",
      "[placeholder: no source in this document's packet covers 6. Background]",
      "",
      "2026-10-06T15:00:00.000Z",
    );
    const reopened = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: [
          { number: 3, option: "retry" },
          { number: 2, option: "write_myself" },
        ],
      })
    ).json();
    expect(reopened.applied.map((item: { number: number }) => item.number)).toEqual([3]);
    expect(reopened.unread.map((item: { number: number; reason: string }) => [item.number, item.reason])).toEqual([
      [2, "already_answered"],
    ]);
    expect(reopened.regenerate).toEqual(["background"]);
  });

  it("keeps a decision open after Add a source, so Retry can follow once the source is added", async () => {
    const id = await draftedDocument();
    const added = await (
      await answer(id, roster.cookie(roster.sarah), { answers: [{ number: 3, option: "add_source" }] })
    ).json();
    expect(added.applied.map((item: { option: string }) => item.option)).toEqual(["add_source"]);
    expect(added.regenerate).toEqual([]);
    expect((await view(id)).decisions[2]).toMatchObject({ open: true, answer: { option: "add_source" } });

    const retried = await (
      await answer(id, roster.cookie(roster.sarah), { answers: [{ number: 3, option: "retry" }] })
    ).json();
    expect(retried.unread).toEqual([]);
    expect(retried.regenerate).toEqual(["background"]);
    expect((await view(id)).decisions[2]).toMatchObject({ open: false, answer: { option: "retry" } });
  });

  it("answers neither time a decision named twice in one reply, even when one of the two cannot be read", async () => {
    const id = await draftedDocument();
    const result = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: [
          { number: 3, option: "retry" },
          { sectionId: "background", option: "supply_value", value: "x" },
          { number: 1, option: "supply_value", value: "10 mg" },
          { number: 1, option: "supply_value" },
        ],
      })
    ).json();
    expect(result.applied).toEqual([]);
    expect(
      result.unread.map((item: { number?: number; sectionId?: string; reason: string }) => [
        item.number,
        item.sectionId,
        item.reason,
      ]),
    ).toEqual([
      [3, "background", "answered_twice"],
      [3, "background", "answered_twice"],
      [1, "strength", "answered_twice"],
      [1, "strength", "answered_twice"],
    ]);
    expect((await deps.documents.currentOf(id))?.document.inputs).toBeNull();
  });

  it("shows a supplied value only to a person who may open the document, as the questions view does", async () => {
    const id = await draftedDocument();
    const posted = await (
      await answer(id, roster.cookie(roster.sarah), { answers: [{ number: 1, option: "supply_value", value: SECRET }] })
    ).text();
    expect(posted).toContain(SECRET);
    const questions = (cookie: string) =>
      getQuestions(request(`/api/documents/${id}/questions`, "GET", cookie), params(id));
    // A reader the document is shared with sees the value in the questions view already, as the document's answer.
    const shared = await (await questions(roster.cookie(roster.jordan))).json();
    expect(shared.inputs.find((item: { key: string }) => item.key === "strength")?.answer).toBe(SECRET);
    expect(JSON.stringify(await (await read(id, roster.cookie(roster.jordan))).json())).toContain(SECRET);
    // A person who may not open the document gets neither.
    for (const response of [
      await read(id, roster.cookie(roster.sam)),
      await questions(roster.cookie(roster.sam)),
      await read(id, ""),
    ]) {
      expect(response.status === 404 || response.status === 401).toBe(true);
      expect(await response.text()).not.toContain(SECRET);
    }
  });

  it("logs ids and counts only, never a value", async () => {
    const id = await draftedDocument();
    await answer(id, roster.cookie(roster.sarah), {
      answers: [
        { number: 1, option: "supply_value", value: SECRET },
        { number: 3, option: "retry" },
      ],
    });
    const line = logs.find((entry) => entry.includes("documents.decisions.apply"));
    expect(JSON.parse(line ?? "{}")).toEqual({
      at: "documents.decisions.apply",
      documentId: id,
      applied: 2,
      unread: 0,
      options: { supply_value: 1, retry: 1 },
      changed: 1,
      regenerate: 4,
    });
    expect(logs.join("\n")).not.toContain(SECRET);
  });
});

describe("a decision's note on its section", () => {
  it("is saved with the section, so it outlives a restart", async () => {
    const id = await draftedDocument();
    const response = await answer(id, roster.cookie(roster.sarah), {
      answers: [
        { number: 3, option: "not_applicable" },
        { number: 2, option: "write_myself" },
      ],
    });
    expect(response.status).toBe(200);
    const saved = await deps.units.current(id);
    expect(saved.find((unit) => unit.sectionId === "background")?.note).toContain(
      "Decision: marked not applicable by Sarah Chen",
    );
    expect(saved.find((unit) => unit.sectionId === "composition")?.note).toContain(
      "Decision: Sarah Chen will write this section",
    );
    expect(saved.find((unit) => unit.sectionId === "strength")).toBeUndefined();
  });
});
