import { nativeSources } from "../support/nativeSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { CONTRACT, type GenerationRequest } from "@/server/agents/contract";
import { SkillRecord } from "@/shared/api/skills";
import type { QuestionsView } from "@/lib/questions";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { GET as getQuestions } from "../../src/app/api/documents/[id]/questions/route";
import { PUT as putAnswers } from "../../src/app/api/documents/[id]/answers/route";
import { POST as generate } from "../../src/app/api/documents/[id]/generate/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

// Synthetic data only: the invented product XY-1234. No network: the agents are a stubbed fetch on the loopback
// interface, which records the request each run is sent.

const LIBRARY_DOC = "demo-sample-handling";
const SECRET = "XY-1234 Synthetic Pharma Ltd, 1 Invented Way";
const STRUCTURING = "Which XY-1234 strengths are filed?";
const STRUCTURING_ANSWER = "Only the XY-1234 5 mg tablet, filed confidentially";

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
      structuring_questions: [STRUCTURING],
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
  vi.unstubAllGlobals();
  delete process.env.AGENTS_URL;
});

async function newDocument(cookie = roster.cookie(roster.sarah)): Promise<string> {
  const created = await createDocument(
    request("/api/documents", "POST", cookie, {
      skillId: "skill-xy-1234-cpp",
      title: "XY-1234 CPP",
      sourceIds: [LIBRARY_DOC],
      modelId: "mock",
    }),
  );
  expect(created.status).toBe(201);
  return ((await created.json()).doc as { id: string }).id;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const questions = (id: string, cookie: string) =>
  getQuestions(request(`/api/documents/${id}/questions`, "GET", cookie), params(id));
const answer = (id: string, cookie: string, body: unknown) =>
  putAnswers(request(`/api/documents/${id}/answers`, "PUT", cookie, body), params(id));

describe("GET /api/documents/:id/questions", () => {
  it("lists each input with its question, why and answer, the structuring question, and the next two in outline order", async () => {
    const id = await newDocument();
    const response = await questions(id, roster.cookie(roster.sarah));
    expect(response.status).toBe(200);
    const view = (await response.json()) as QuestionsView;
    expect(view.inputs).toEqual([
      {
        kind: "input",
        key: "applicant_name",
        label: "1. Applicant",
        question: 'What should "1. Applicant" say?',
        why: { fills: [{ id: "applicant", heading: "1. Applicant" }], picksColumnOf: [], decides: [] },
        answer: null,
        skipped: false,
      },
      {
        kind: "input",
        key: "strength",
        label: "3. Strength",
        question: 'What should "3. Strength" say?',
        why: {
          fills: [{ id: "strength", heading: "3. Strength" }],
          picksColumnOf: [{ id: "composition", heading: "4. Composition" }],
          decides: [{ id: "strength-bridging", heading: "5. Strength bridging", oneOf: ["10 mg"] }],
        },
        answer: null,
        skipped: false,
      },
    ]);
    expect(view.structuring).toEqual([
      { kind: "structuring", key: STRUCTURING, question: STRUCTURING, answer: null, skipped: false },
    ]);
    expect(view).toMatchObject({ documentId: id, total: 3, answered: 0, complete: false });
    expect(view.next.map((item) => item.key)).toEqual(["applicant_name", "strength"]);
  });

  it("asks an input in the words its section declares, and the others in the form their heading gives", async () => {
    const current = (await deps.skills.getCurrent("skill-xy-1234-cpp"))!.record;
    const declared = [{ ...SECTIONS[0], metadata: { ...SECTIONS[0].metadata, question: "Which company applies for the XY-1234 CPP?" } }, ...SECTIONS.slice(1)];
    await deps.skills.append(SkillRecord.parse({ ...current, sections: declared }), [], { writeKind: "manual_save", createdBy: "" });
    const id = await newDocument();
    const view = (await (await questions(id, roster.cookie(roster.sarah))).json()) as QuestionsView;
    expect(view.inputs.map((item) => [item.key, item.question])).toEqual([
      ["applicant_name", "Which company applies for the XY-1234 CPP?"],
      ["strength", 'What should "3. Strength" say?'],
    ]);
    const saved = await answer(id, roster.cookie(roster.sarah), { answers: { applicant_name: SECRET } });
    expect(((await saved.json()) as QuestionsView).inputs[0].question).toBe("Which company applies for the XY-1234 CPP?");
  });

  it("needs a signed-in person who may see the document", async () => {
    const id = await newDocument();
    expect((await questions(id, "")).status).toBe(401);
    expect((await questions(id, roster.cookie(roster.sam))).status).toBe(404); // another author's document
    expect((await questions("doc-missing", roster.cookie(roster.sarah))).status).toBe(404);
    expect((await questions(id, roster.cookie(roster.jordan))).status).toBe(200); // a business admin sees every document
  });
});

describe("PUT /api/documents/:id/answers", () => {
  it("stores the answers on the document's row with who and when, and says which sections they touch", async () => {
    const id = await newDocument();
    const first = await answer(id, roster.cookie(roster.sarah), { answers: { applicant_name: SECRET } });
    expect(first.status).toBe(200);
    const saved = await first.json();
    expect(saved.affectedSections).toEqual(["applicant"]);
    expect(saved.next.map((item: { key: string }) => item.key)).toEqual(["strength", STRUCTURING]);
    expect(saved).toMatchObject({
      answered: 1,
      answeredBy: roster.sarah.email,
      answeredAt: "2026-10-06T14:00:00.000Z",
    });

    const second = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: { strength: "10 mg" },
        structuring: { [STRUCTURING]: STRUCTURING_ANSWER },
      })
    ).json();
    expect(second.affectedSections).toEqual(["strength", "composition", "strength-bridging"]);
    expect(second).toMatchObject({ complete: true, next: [] });

    // The same value again touches nothing; a structuring answer touches nothing the agents see.
    const same = await (
      await answer(id, roster.cookie(roster.sarah), {
        answers: { strength: "10 mg" },
        structuring: { [STRUCTURING]: "Both" },
      })
    ).json();
    expect(same.affectedSections).toEqual([]);

    const row = (await deps.documents.currentOf(id))?.document;
    expect(row?.inputs).toEqual({
      answers: { applicant_name: SECRET, strength: "10 mg" },
      structuring: { [STRUCTURING]: "Both" },
      skipped: [],
      skippedStructuring: [],
      answeredBy: roster.sarah.email,
      answeredAt: "2026-10-06T14:00:00.000Z",
    });
    expect(row?.audit.map((entry) => entry.action)).toEqual(["Created"]);

    const view = (await (await questions(id, roster.cookie(roster.sarah))).json()) as QuestionsView;
    expect(view.inputs.map((item) => item.answer)).toEqual([SECRET, "10 mg"]);
  });

  it("skips an item so it is not asked again, and clearing a skipped key's answer is a change to its sections", async () => {
    const id = await newDocument();
    await answer(id, roster.cookie(roster.sarah), { answers: { strength: "5 mg" } });
    const skipped = await (
      await answer(id, roster.cookie(roster.sarah), { skipped: ["strength"], skippedStructuring: [STRUCTURING] })
    ).json();
    expect(skipped.affectedSections).toEqual(["strength", "composition", "strength-bridging"]);
    expect(skipped.next.map((item: { key: string }) => item.key)).toEqual(["applicant_name"]);
    expect(skipped.inputs[1]).toMatchObject({ key: "strength", answer: null, skipped: true });
  });

  it("refuses keys and questions the skill does not ask, without echoing a value", async () => {
    const id = await newDocument();
    // A structuring question skipped as an input is not an input the skill asks for, and the other way round.
    for (const body of [
      { answers: { applicant_name: "ok", not_asked: SECRET } },
      { skipped: ["not_asked"] },
      { skipped: [STRUCTURING] },
    ]) {
      const response = await answer(id, roster.cookie(roster.sarah), body);
      expect(response.status).toBe(422);
      const text = await response.text();
      expect(JSON.parse(text).error).toMatchObject({ code: "unknown_input", details: { count: 1 } });
      expect(text).not.toContain(SECRET);
    }
    const question = await answer(id, roster.cookie(roster.sarah), { structuring: { "A question not asked": SECRET } });
    expect(question.status).toBe(422);
    expect((await question.json()).error.code).toBe("unknown_question");
    for (const body of [{ skippedStructuring: ["A question not asked"] }, { skippedStructuring: ["strength"] }]) {
      expect((await (await answer(id, roster.cookie(roster.sarah), body)).json()).error.code).toBe("unknown_question");
    }
    expect((await deps.documents.currentOf(id))?.document.inputs).toBeNull();
  });

  it("holds values to the contract's limits and refuses what is not text", async () => {
    const id = await newDocument();
    const long = await answer(id, roster.cookie(roster.sarah), { answers: { applicant_name: "x".repeat(4_001) } });
    expect(long.status).toBe(422);
    const longText = await long.text();
    expect(JSON.parse(longText).error).toMatchObject({
      code: "input_too_long",
      details: { keys: ["applicant_name"], max: 4_000 },
    });
    expect(longText).not.toContain("x".repeat(100));
    expect(
      (await answer(id, roster.cookie(roster.sarah), { answers: { applicant_name: "x".repeat(4_000) } })).status,
    ).toBe(200);

    const longStructuring = await answer(id, roster.cookie(roster.sarah), {
      structuring: { [STRUCTURING]: "y".repeat(4_001) },
    });
    expect((await longStructuring.json()).error.code).toBe("answer_too_long");
    const notText = await answer(id, roster.cookie(roster.sarah), { answers: { applicant_name: 42 } });
    expect(notText.status).toBe(422);
    expect((await notText.json()).error.code).toBe("invalid_answer");
    expect((await answer(id, roster.cookie(roster.sarah), [])).status).toBe(400);
    expect((await answer(id, roster.cookie(roster.sarah), { skipped: "strength" })).status).toBe(400);
    expect((await answer(id, roster.cookie(roster.sarah), { skippedStructuring: [STRUCTURING, 1] })).status).toBe(400);
  });

  it("needs docgen.generate and the document's owner, and the application's origin", async () => {
    const id = await newDocument();
    const body = { answers: { applicant_name: SECRET } };
    expect((await answer(id, "", body)).status).toBe(401);
    expect((await answer(id, roster.cookie(roster.maya), body)).status).toBe(403); // a skills creator generates nothing
    expect((await answer(id, roster.cookie(roster.sam), body)).status).toBe(404); // another author's document
    const crossSite = new Request(`http://localhost:3001/api/documents/${id}/answers`, {
      method: "PUT",
      headers: {
        cookie: roster.cookie(roster.sarah),
        origin: "https://elsewhere.example",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect((await putAnswers(crossSite, params(id))).status).toBe(403);
    expect((await deps.documents.currentOf(id))?.document.inputs).toBeNull();
  });

  it("logs ids and counts only, never a value", async () => {
    const id = await newDocument();
    await answer(id, roster.cookie(roster.sarah), {
      answers: { applicant_name: SECRET },
      structuring: { [STRUCTURING]: STRUCTURING_ANSWER },
    });
    const line = logs.find((entry) => entry.includes("documents.answers.save"));
    expect(JSON.parse(line ?? "{}")).toEqual({
      at: "documents.answers.save",
      documentId: id,
      answered: 1,
      structuring: 1,
      skipped: 0,
      changed: 1,
      affected: 1,
    });
    expect(logs.join("\n")).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(STRUCTURING_ANSWER);
  });
});

describe("the stored answers reach the agents", () => {
  function fakeAgents() {
    const sent: GenerationRequest[] = [];
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      expect(String(url)).toBe("http://127.0.0.1:8020/run_sse");
      const body = String(init?.body);
      bodies.push(body);
      const run = JSON.parse(JSON.parse(body).newMessage.parts[0].text) as GenerationRequest;
      sent.push(run);
      // One unit per requested section, then done: the generate route refuses a run that ends early.
      const envelope = (seq: number, type: string, data: Record<string, unknown>) => ({
        contract: CONTRACT,
        version: "1",
        runId: "run-1",
        seq,
        type,
        agent: "orchestrator",
        correlationId: run.correlationId,
        data,
      });
      const total = run.sections.length;
      const units = run.sections.map((section, index) =>
        envelope(index + 1, "unit", {
          index,
          total,
          unit: {
            id: `${run.documentId}:${section.id}`,
            docId: run.documentId,
            sectionId: section.id,
            heading: section.heading,
            contentMd: "[placeholder: awaiting the value from the person creating this document]",
            citations: [],
            confidence: 0,
            status: "NEEDS_AUTHOR",
            modelId: "deterministic",
            skillRev: "1.0",
          },
        }),
      );
      const done = envelope(total + 1, "done", {
        documentId: run.documentId,
        generated: total,
        byStatus: {},
        partial: false,
      });
      const frames = [...units, done].map(
        (docgen) => `data: ${JSON.stringify({ id: "e", author: "orchestrator", customMetadata: { docgen } })}\n\n`,
      );
      return new Response(frames.join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    process.env.AGENTS_URL = "http://127.0.0.1:8020";
    return { sent, bodies };
  }

  const run = async (id: string) => {
    const response = await generate(
      request(`/api/documents/${id}/generate`, "POST", roster.cookie(roster.sarah), { sectionIds: ["applicant"] }),
      params(id),
    );
    return response.text();
  };

  it("sends the answered inputs as the request's inputs, no skipped key, and the structuring answers in the author's instructions", async () => {
    const id = await newDocument();
    await answer(id, roster.cookie(roster.sarah), {
      answers: { applicant_name: SECRET },
      structuring: { [STRUCTURING]: STRUCTURING_ANSWER },
      skipped: ["strength"],
    });
    const { sent } = fakeAgents();
    const stream = await run(id);
    expect(stream).toContain("event: done");
    expect(sent).toHaveLength(1);
    expect(sent[0].inputs).toEqual({ applicant_name: SECRET });
    expect(sent[0].documentId).toBe(id);
    expect(sent[0].instructions).toBe(`The author's answers to the skill's questions:\n- ${STRUCTURING} Answer: ${STRUCTURING_ANSWER}`);
    expect(logs.join("\n")).not.toContain(STRUCTURING_ANSWER);
  });

  it("puts the structuring answers after the document's own instructions", async () => {
    const created = await createDocument(
      request("/api/documents", "POST", roster.cookie(roster.sarah), {
        skillId: "skill-xy-1234-cpp",
        title: "XY-1234 CPP",
        sourceIds: [LIBRARY_DOC],
        modelId: "mock",
        instructions: "Write for the synthetic XY-1234 reviewers.",
      }),
    );
    const id = ((await created.json()).doc as { id: string }).id;
    await answer(id, roster.cookie(roster.sarah), { structuring: { [STRUCTURING]: STRUCTURING_ANSWER } });
    const { sent } = fakeAgents();
    await run(id);
    expect(sent[0].instructions).toBe(`Write for the synthetic XY-1234 reviewers.\n\nThe author's answers to the skill's questions:\n- ${STRUCTURING} Answer: ${STRUCTURING_ANSWER}`);
  });

  it("sends no inputs and no instructions for a document never answered, so input sections come back NEEDS_AUTHOR", async () => {
    const id = await newDocument();
    const { sent } = fakeAgents();
    await run(id);
    expect(sent[0].inputs).toEqual({});
    expect(sent[0]).not.toHaveProperty("instructions");
  });
});
