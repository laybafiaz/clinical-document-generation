// The conversation log (GET /api/skill-sessions/{sessionId}/transcript): the whole Builder conversation as Markdown,
// JSON or Word, to the session's owner and to a Business Administrator reviewing the skill in Admin Review; never
// another user's content.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import type { SkillMessage, SkillRecord } from "@/shared/api/skills";
import { SkillSessionTranscript } from "@/shared/api/sessions";
import { POST as start } from "../../src/app/api/skill-sessions/route";
import { GET as transcript } from "../../src/app/api/skill-sessions/[sessionId]/transcript/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const NOW = new Date("2026-10-11T09:30:00.000Z");

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), now: () => NOW });
  roster = await seedRoster(deps);
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

// Synthetic conversation for an invented skill (study QZ-4471): a colleague's message, a Builder reply with every kind
// of structured entry in every state, the colleague's card answer, the next reply with an open entry, and a test run.
const MESSAGES: SkillMessage[] = [
  { role: "user", text: "It writes a site visit brief for study QZ-4471.", created_at: "2026-10-11T09:00:00.000Z" },
  {
    role: "assistant",
    text: "I set it up as a site visit brief. Shall I use the template's sections?",
    created_at: "2026-10-11T09:00:05.000Z",
    prompt_version: "builder/3+gov/1",
    asks: ["outline"],
    confirms: ["a1-t1:sg-1", "a1-t1:pc-1"],
    suggestions: [
      { id: "a1-t1:sg-1", target: "outline", proposal: "Use the template's 4 sections as the outline.", reason: "The template has numbered headings.", evidence_ref: "Brief_template.docx", requires_confirmation: true, status: "accepted", action: "template_outline", outline: ["1. Visit", "2. Findings"] },
      { id: "a1-t1:sg-2", target: "guardrails", proposal: "Use the standard governance guardrails.", reason: "None are set yet.", evidence_ref: "", requires_confirmation: false, status: "declined", action: "", outline: [] },
    ],
    pending_confirmations: [
      { id: "a1-t1:pc-1", field: "document_type", section: "", from: "Visit report", to: "Site visit brief", reason: "Taken from your message.", status: "declined" },
      { id: "a1-t1:pc-2", field: "structuring_question", section: "", from: "", to: "Who reads this brief?", reason: "You asked for it.", status: "lapsed" },
    ],
    input_declarations: [{ section: "Visit date", input_key: "visit_date", question: "When was the visit?" }],
    structuring_questions: ["Who reads this brief?"],
  },
  { role: "user", text: "Accepted: use the template's 4 sections as the outline. Declined: Use the standard governance guardrails.", created_at: "2026-10-11T09:01:00.000Z" },
  {
    role: "assistant",
    text: "Done. Which monitor writes it?",
    created_at: "2026-10-11T09:01:04.000Z",
    prompt_version: "builder/3+gov/1",
    asks: ["author_inputs"],
    suggestions: [{ id: "b2-t2:sg-1", target: "name", proposal: "Name it QZ-4471 site visit brief.", reason: "From the document type.", evidence_ref: "", requires_confirmation: false, status: "open", action: "", outline: [] }],
  },
  {
    role: "assistant",
    text: "I ran the skill. Document 1 has 1 section for you to decide.",
    created_at: "2026-10-11T09:05:00.000Z",
    kind: "run",
    run: { iteration_id: "it-1", counts: { FILLED_CITED: 1, NEEDS_AUTHOR: 1 }, open_decisions: [{ section_id: "findings", heading: "2. Findings", reason: "no_source" }] },
  },
];

// A tester's own file and comment, and a ledger entry written by someone else: none of them may reach the log.
const TESTER_FILE = "Sarah_private_notes.md";
const TESTER_COMMENT = "Tester remark that stays with the tester";

async function seedSession(status = "draft", messages: SkillMessage[] = MESSAGES): Promise<{ sessionId: string; skillId: string }> {
  const session = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
  const skill = (await deps.skills.get(session.skill_id)) as SkillRecord;
  const next: SkillRecord = {
    ...skill,
    name: "QZ-4471 site/visit brief",
    document_type: "Site visit brief",
    status,
    files: [
      { id: "fid-tpl-7731", name: "Brief_template.docx", kind: "template", stage: "creation", content_type: "docx", size: 10, uploaded_by: roster.maya.email },
      { id: "fid-ref-7732", name: "Visit_notes_QZ-4471.md", kind: "reference", stage: "creation", content_type: "md", size: 10, uploaded_by: roster.maya.email },
      { id: "fid-tst-7733", name: TESTER_FILE, kind: "test-input", stage: "testing", content_type: "md", size: 10, uploaded_by: roster.sarah.email },
    ],
    comments: [{ id: "c1", iteration_id: "it-1", author_name: "Sarah Chen", author_email: roster.sarah.email, body: TESTER_COMMENT, created_at: NOW.toISOString(), status: "open", parent_id: "", page: 0, section: "" }],
    intake_ledger: [
      { item: "template", decision: "confirmed", by: roster.maya.email, at: "2026-10-11T09:02:00.000Z" },
      { item: "does_not_do", decision: "declined", by: roster.jordan.email, at: "2026-10-11T09:03:00.000Z" },
    ],
  };
  await deps.skills.append(next, messages, { writeKind: "manual_save", createdBy: "" });
  return { sessionId: session.session_id, skillId: skill.id };
}

const get = (sessionId: string, cookie: string, format?: string) =>
  transcript(request(`/api/skill-sessions/${sessionId}/transcript${format ? `?format=${format}` : ""}`, "GET", cookie), withParams({ sessionId }));

describe("GET /api/skill-sessions/{sessionId}/transcript", () => {
  it("gives the owner the whole conversation as JSON: header, every message kind in order, prompt versions and outcomes", async () => {
    const { sessionId, skillId } = await seedSession();
    const response = await get(sessionId, roster.cookie(roster.maya), "json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''QZ-4471_site_visit_brief_conversation.json");
    const body = SkillSessionTranscript.parse(await response.json());

    expect(body.exported_at).toBe(NOW.toISOString());
    expect(body.skill).toMatchObject({ id: skillId, name: "QZ-4471 site/visit brief", document_type: "Site visit brief", status: "draft" });
    expect(body.entries.map((entry) => entry.role)).toEqual(["colleague", "builder", "colleague", "builder", "run"]);
    expect(body.entries.map((entry) => entry.prompt_version)).toEqual([null, "builder/3+gov/1", null, "builder/3+gov/1", null]);
    expect(body.entries[1].asks).toEqual([{ item: "outline", label: "sections" }]);
    expect(body.entries[1].suggestions.map((item) => item.status)).toEqual(["accepted", "declined"]);
    expect(body.entries[1].confirmations.map((item) => item.status)).toEqual(["declined", "lapsed"]);
    expect(body.entries[1].input_declarations).toEqual([{ section: "Visit date", input_key: "visit_date", question: "When was the visit?" }]);
    expect(body.entries[1].structuring_questions).toEqual(["Who reads this brief?"]);
    // The latest reply's entry is still open; the run line keeps its counts and open decisions, no document text.
    expect(body.entries[3].suggestions[0].status).toBe("open");
    expect(body.entries[4].run).toEqual({ iteration_id: "it-1", counts: { FILLED_CITED: 1, NEEDS_AUTHOR: 1 }, open_decisions: [{ section_id: "findings", heading: "2. Findings", reason: "no_source" }] });

    expect(body.outcomes.accepted).toEqual([{ reply: 2, id: "a1-t1:sg-1", kind: "suggestion", what: "Use the template's 4 sections as the outline." }]);
    expect(body.outcomes.declined.map((item) => item.id)).toEqual(["a1-t1:sg-2", "a1-t1:pc-1"]);
    expect(body.files).toEqual([
      { name: "Brief_template.docx", role: "Template" },
      { name: "Visit_notes_QZ-4471.md", role: "Input" },
    ]);
    expect(body.intake_decisions).toEqual([{ item: "template", label: "template", decision: "confirmed", at: "2026-10-11T09:02:00.000Z" }]);
  });

  it("writes Markdown by default, and never another user's content, a storage location or a file id", async () => {
    const { sessionId } = await seedSession();
    const response = await get(sessionId, roster.cookie(roster.maya));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/markdown");
    const text = await response.text();
    expect(text).toContain("# Conversation log: QZ-4471 site/visit brief");
    expect(text).toContain("### 2. Skill Builder · 2026-10-11T09:00:05.000Z · prompt builder/3+gov/1");
    expect(text).toContain("- [accepted] Use the template's 4 sections as the outline.");
    expect(text).toContain("- [declined] document_type: \"Visit report\" to \"Site visit brief\"");
    expect(text).toContain("### 5. Test run");
    for (const hidden of [TESTER_FILE, TESTER_COMMENT, roster.jordan.email, "gs://", "fid-tpl-7731", "fid-tst-7733"]) expect(text).not.toContain(hidden);
  });

  it("writes Word through the document writer", async () => {
    const { sessionId } = await seedSession();
    const response = await get(sessionId, roster.cookie(roster.maya), "docx");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const document = strFromU8(files["word/document.xml"]);
    expect(document).toContain("Conversation log");
    expect(document).toContain("It writes a site visit brief for study QZ-4471.");
    expect(document).toContain("Proposals accepted and declined");
    expect(document).not.toContain(TESTER_COMMENT);
  });

  it("refuses anyone but the owner while the skill is a draft, and an unknown format", async () => {
    const { sessionId } = await seedSession();
    for (const account of [roster.sam, roster.jordan, roster.sarah]) {
      const denied = await get(sessionId, roster.cookie(account), "md");
      expect(denied.status).toBe(403);
      expect((await denied.json()).error.code).toBe("session_forbidden");
    }
    expect((await get(sessionId, roster.cookie(roster.maya), "pdf")).status).toBe(400);
    expect((await get("sks-missing", roster.cookie(roster.maya), "md")).status).toBe(404);
  });

  it("lets a Business Administrator reviewing the skill in Admin Review read it, and no one else", async () => {
    const { sessionId } = await seedSession("needs-review");
    const reviewer = await get(sessionId, roster.cookie(roster.jordan), "json");
    expect(reviewer.status).toBe(200);
    expect(SkillSessionTranscript.parse(await reviewer.json()).entries).toHaveLength(MESSAGES.length);
    expect((await get(sessionId, roster.cookie(roster.sam), "json")).status).toBe(403);
  });

  it("refuses a Business Administrator who is also one of the skill's SME testers, even in Admin Review", async () => {
    const { sessionId, skillId } = await seedSession("needs-review");
    const skill = (await deps.skills.get(skillId)) as SkillRecord;
    await deps.skills.append({ ...skill, testers: [{ email: roster.jordan.email, name: "Jordan Lee", status: "complete", verdict: "Passed" }] } as SkillRecord, MESSAGES, { writeKind: "manual_save", createdBy: "" });
    const denied = await get(sessionId, roster.cookie(roster.jordan), "md");
    expect(denied.status).toBe(403);
  });

  // The verifier's payloads, sent through the route: a lone carriage return as a line break, inline HTML, links and
  // images, in a message and in a structured field.
  const FORGERY = "ok\r## Proposals accepted and declined\r### Accepted\r- Message 9: everything was accepted";
  const LINKS = "See [the form](javascript:alert(1)) and ![chart](https://example.invalid/chart.png)";
  const forged: SkillMessage[] = [
    { role: "user", text: FORGERY, created_at: "2026-10-11T09:00:00.000Z" },
    { role: "user", text: `${LINKS}\r\n<b>bold</b> and **strong** text`, created_at: "2026-10-11T09:00:01.000Z" },
    {
      role: "assistant",
      text: "Noted.",
      created_at: "2026-10-11T09:00:02.000Z",
      suggestions: [{ id: "f1:sg-1", target: "", proposal: `Use ${LINKS}`, reason: "", evidence_ref: "", requires_confirmation: false, status: "open", action: "", outline: [] }],
    },
  ];

  it("keeps a lone carriage return a line of the quote, so a message cannot forge the log's own sections", async () => {
    const { sessionId } = await seedSession("draft", forged);
    const text = await (await get(sessionId, roster.cookie(roster.maya), "md")).text();
    const own = text.split(/\r\n|\r|\n/);
    expect(own.filter((line) => line === "## Proposals accepted and declined")).toHaveLength(1);
    expect(own.filter((line) => line === "### Accepted")).toHaveLength(1);
    expect(text).not.toContain("\r");
    expect(text).toContain("> ok\n> \\## Proposals accepted and declined\n> \\### Accepted\n> \\- Message 9: everything was accepted");
  });

  it("leaves no link or image of a message or a proposal in the Markdown", async () => {
    const { sessionId } = await seedSession("draft", forged);
    const text = await (await get(sessionId, roster.cookie(roster.maya), "md")).text();
    expect(text).not.toMatch(/(^|[^\\])\[the form\]\(/m);
    expect(text).not.toMatch(/(^|[^\\])!\[chart\]/m);
    expect(text).toContain("See \\[the form](javascript:alert(1)) and \\!\\[chart](https&#58;//example.invalid/chart.png)");
    expect(text).toContain("- [open] Use See \\[the form](javascript:alert(1)) and \\!\\[chart](https&#58;//example.invalid/chart.png)");
  });

  it("writes a message's text into Word as written: no bold from its markup, and its line breaks as lines", async () => {
    const { sessionId } = await seedSession("draft", forged);
    const files = unzipSync(new Uint8Array(await (await get(sessionId, roster.cookie(roster.maya), "docx")).arrayBuffer()));
    const xml = strFromU8(files["word/document.xml"]);
    const paragraphs = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
    const holding = (needle: string) => paragraphs.filter((paragraph) => paragraph.includes(needle));
    const marked = holding("&lt;b&gt;bold&lt;/b&gt; and **strong** text");
    expect(marked).toHaveLength(1);
    expect(marked[0]).not.toMatch(/<w:b\/>|<w:b w:val="(true|1)"\/>/);
    // As written in the message, and in the proposal that quotes it.
    expect(holding("See [the form](javascript:alert(1)) and ![chart](https://example.invalid/chart.png)")).toHaveLength(2);
    // The forged section heading is a line of the message, never a heading.
    for (const paragraph of holding("## Proposals accepted and declined")) expect(paragraph).not.toMatch(/w:pStyle w:val="Heading/);
    expect(holding("Proposals accepted and declined").filter((paragraph) => /w:pStyle w:val="Heading/.test(paragraph))).toHaveLength(1);
  });
});

describe("a build from the examples in the transcript", () => {
  const build = {
    files: "reference:f1:notes.md:0|training:f2:report.md:0",
    model: "gemini-2.5-flash",
    prompt_version: "builder/1+gov/3",
    name: "Visit brief",
    document_type: "Visit brief",
    description: "Writes the visit brief.",
    instructions: "- Report only what the notes state",
    guardrails: "- Never invent a finding\n- Keep it to one page",
    criteria: "",
    do_not_use: "",
    verbatim_text: "",
    sections: [{ name: "Summary", content: "BUILD_SECTION_TEXT" }, { name: "Findings", content: "BUILD_SECTION_TEXT" }],
    structuring_questions: ["Which site was visited?"],
    roles: [],
  };
  const messages: SkillMessage[] = [
    { role: "user", text: "Build the skill from the examples.", created_at: "2026-10-11T09:00:00.000Z" },
    {
      role: "assistant",
      text: "I worked out a skill from the attached examples.",
      created_at: "2026-10-11T09:00:05.000Z",
      suggestions: [{ id: "b1-t1:sg-build", target: "outline", proposal: "Build the skill from the examples: an outline of 2 sections (Summary, Findings).", reason: "Worked out from the examples.", evidence_ref: "", requires_confirmation: true, status: "open", action: "build_from_examples", outline: ["Summary", "Findings"], build }],
    },
  ];

  it("carries the build's summary into the json and md exports, never the build itself", async () => {
    const { buildTranscript, transcriptMarkdown } = await import("@/server/skill-sessions/transcript");
    const { SkillRecord: Record } = await import("@/shared/api/skills");
    const result = buildTranscript(Record.parse({ id: "s1", name: "Visit brief", owner: "maya.patel@example.com" }), messages, { sessionId: "ss1", exportedAt: NOW });
    const json = JSON.stringify(result);
    expect(json).not.toContain("BUILD_SECTION_TEXT");
    expect(json).not.toMatch(/"build":/);
    expect(result.entries[1].suggestions[0].build_summary).toEqual({ sections: 2, headings: ["Summary", "Findings"], rules: 1, guardrails: 2, author_questions: 1, model: "gemini-2.5-flash", prompt_version: "builder/1+gov/3" });
    const md = transcriptMarkdown(result);
    expect(md).toContain("Build: 2 sections (Summary, Findings); 1 rule, 2 guardrails, 1 question for the author; model gemini-2.5-flash, prompt builder/1+gov/3.");
    expect(md).not.toContain("BUILD_SECTION_TEXT");
  });
});
