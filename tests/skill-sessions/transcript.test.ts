// The conversation log's writers (skill-sessions/transcript.ts): the transcript built from a record and its messages,
// the Markdown written from it by hand, and what a message cannot forge in it or in the Word file.
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { marked } from "marked";
import { buildTranscript, transcriptDocx, transcriptFileName, transcriptMarkdown } from "@/server/skill-sessions/transcript";
import { TRANSCRIPT_VERSION, type SkillSessionTranscript } from "@/shared/api/sessions";
import { SkillRecord, type SkillMessage } from "@/shared/api/skills";

// Synthetic: an invented brief for study QZ-4471.
const transcript = (over: Partial<SkillSessionTranscript> = {}): SkillSessionTranscript => ({
  format: TRANSCRIPT_VERSION,
  exported_at: "2026-10-11T09:30:00.000Z",
  session_id: "sks-7",
  skill: { id: "s7", name: "QZ-4471 brief", document_type: "Site visit brief", version: "1.2", status: "draft", owner: "maya.patel@example.com" },
  files: [{ name: "Brief_template.docx", role: "Template" }],
  intake_decisions: [{ item: "template", label: "template", decision: "no_template", at: "2026-10-11T09:02:00.000Z" }],
  entries: [
    {
      index: 1,
      at: "2026-10-11T09:00:00.000Z",
      role: "colleague",
      text: "# Not a heading\nIt writes a brief | with a pipe.",
      prompt_version: null,
      asks: [],
      confirms: [],
      suggestions: [],
      confirmations: [],
      input_declarations: [],
      structuring_questions: [],
      run: null,
    },
    {
      index: 2,
      at: "2026-10-11T09:00:05.000Z",
      role: "builder",
      text: "Shall I rename it?",
      prompt_version: "builder/3+gov/1",
      asks: [{ item: "name", label: "skill name" }],
      confirms: ["t2:pc-1"],
      suggestions: [{ id: "t2:sg-1", target: "guardrails", proposal: "Use the standard guardrails.", reason: "None are set.", evidence: "", action: "", status: "lapsed" }],
      confirmations: [{ id: "t2:pc-1", field: "name", section: "", from: "Untitled skill", to: "QZ-4471 brief", reason: "From the document type.", status: "accepted" }],
      input_declarations: [{ section: "Visit date", input_key: "visit_date", question: "When was the visit?" }],
      structuring_questions: ["Who reads this brief?"],
      run: null,
    },
    {
      index: 3,
      at: "2026-10-11T09:05:00.000Z",
      role: "run",
      text: "I ran the skill.",
      prompt_version: null,
      asks: [],
      confirms: [],
      suggestions: [],
      confirmations: [],
      input_declarations: [],
      structuring_questions: [],
      run: { iteration_id: "it-1", counts: { FILLED_CITED: 2, NEEDS_AUTHOR: 0 }, open_decisions: [{ section_id: "findings", heading: "2. Findings", reason: "no_source" }] },
    },
  ],
  outcomes: { accepted: [{ reply: 2, id: "t2:pc-1", kind: "confirmation", what: 'name: "Untitled skill" to "QZ-4471 brief"' }], declined: [] },
  ...over,
});

describe("transcriptMarkdown", () => {
  it("writes the header, files, decisions, every message in order and the outcomes", () => {
    const text = transcriptMarkdown(transcript());
    expect(text.startsWith("# Conversation log: QZ-4471 brief\n")).toBe(true);
    for (const line of [
      "| Skill id | s7 |",
      "| Document type | Site visit brief |",
      "| Version | 1.2 |",
      "| Exported | 2026-10-11T09:30:00.000Z |",
      "- Brief_template.docx (Template)",
      "- template: no template (2026-10-11T09:02:00.000Z)",
      "### 1. Colleague · 2026-10-11T09:00:00.000Z",
      "### 2. Skill Builder · 2026-10-11T09:00:05.000Z · prompt builder/3+gov/1",
      "**Asks about:** skill name",
      "- [passed over] Use the standard guardrails. Reason: None are set.",
      '- [accepted] name: "Untitled skill" to "QZ-4471 brief". Reason: From the document type.',
      "- Visit date: When was the visit? (input visit_date)",
      "- Before drafting: Who reads this brief?",
      "### 3. Test run · 2026-10-11T09:05:00.000Z",
      "Document it-1. Sections: FILLED_CITED 2.",
      "- 2. Findings (no_source)",
      '- Message 2: name: "Untitled skill" to "QZ-4471 brief"',
    ]) {
      expect(text).toContain(line);
    }
    const order = ["## Files", "## Intake decisions", "### 1.", "### 2.", "### 3.", "### Accepted", "### Declined"].map((mark) => text.indexOf(mark));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("quotes each message so its own markdown is not read as the log's structure", () => {
    const text = transcriptMarkdown(transcript());
    expect(text).toContain("> \\# Not a heading\n> It writes a brief | with a pipe.");
    expect(text).not.toMatch(/^# Not a heading/m);
  });

  // The verifier's payloads: a message that closes the quote in HTML, block markers at the start of its lines, and
  // structured fields and a skill name with line breaks in them.
  const FORGED_HTML = "Fine.\n</blockquote><h2>Forged section</h2>\n<!-- hidden --> & more";
  const forged = () =>
    transcript({
      skill: { ...transcript().skill, name: "QZ-4471 brief\n## Forged name" },
      files: [{ name: "Notes.md\n## Forged file", role: "Input" }],
      entries: [
        { ...transcript().entries[0], text: `${FORGED_HTML}\n## Forged heading\n---\n1. Forged item\n\`\`\`\n=====` },
        {
          ...transcript().entries[1],
          suggestions: [{ id: "t2:sg-1", target: "", proposal: "Use it.\n## Forged proposal", reason: "Because\r\n# Forged reason", evidence: "<b>x</b>", action: "", status: "open" }],
          confirmations: [{ id: "t2:pc-1", field: "name", section: "", from: "A\n## Forged from", to: "B\n## Forged to", reason: "", status: "open" }],
          structuring_questions: ["Who reads it?\n## Forged question"],
        },
        { ...transcript().entries[2], run: { iteration_id: "it-1", counts: {}, open_decisions: [{ section_id: "x", heading: "2. Findings\n## Forged run heading", reason: "no_source" }] } },
      ],
      outcomes: { accepted: [], declined: [] },
    });

  it("writes no tag, comment or entity of a message's own, and keeps its block markers as text", () => {
    const text = transcriptMarkdown(forged());
    expect(text).not.toMatch(/<\/?(blockquote|h2|b)>|<!--/);
    expect(text).toContain("> &lt;/blockquote&gt;&lt;h2&gt;Forged section&lt;/h2&gt;");
    expect(text).toContain("> &lt;!-- hidden --&gt; &amp; more");
    for (const line of ["> \\## Forged heading", "> \\---", "> 1\\. Forged item", "> \\`\\`\\`", "> \\====="]) expect(text).toContain(line);
  });

  // The verifier's payloads for emphasis, code, strike-through, escapes of their own and bare links, in a message and in a
  // structured field, rendered as a GFM viewer would: nothing of theirs becomes a tag.
  const BS = String.fromCharCode(92);
  const PAYLOADS: Record<string, string> = {
    bold: "**bold** text",
    emphasis: "_em_ and *em* text",
    code: "`code` text",
    strike: "~~strike~~ text",
    "escaped emphasis": `${BS}*em${BS}* text`,
    "escaped code": `${BS}${"`"}code${BS}${"`"} text`,
    "escaped underscore": `${BS}_u${BS}_ text`,
    "escaped link": `${BS}[click](javascript:alert(1)) text`,
    "scheme link": "see https://e.invalid/u",
    "scheme link after an underscore": "see _https://e.invalid/u",
    "www link": "see www.e.invalid",
    "www link after an underscore": "see _www.e.invalid",
    "upper-case www link": "see WWW.e.invalid",
    "mailto link": "see MAILTO:a@e.invalid",
    "email address": "write to a@e.invalid",
    "email address with an underscore in its domain": "write to a@e_x.invalid",
  };
  const MARK = "ZQMARK";
  const GFM_TAGS = /<(em|strong|code|del|a|img)[\s>]/;
  const bodyLine = (md: string, lead: string): string => md.split("\n").find((line) => line.startsWith(lead) && line.includes(MARK)) ?? "";

  for (const [name, payload] of Object.entries(PAYLOADS)) {
    it(`renders a ${name} of a message and of a proposal as text`, () => {
      const base = transcript();
      const md = transcriptMarkdown({
        ...base,
        entries: [
          { ...base.entries[0], text: `${MARK} ${payload}` },
          { ...base.entries[1], suggestions: [{ id: "t2:sg-1", target: "", proposal: `${MARK} ${payload}`, reason: "", evidence: "", action: "", status: "open" }] },
        ],
      });
      for (const line of [bodyLine(md, "> "), bodyLine(md, "- [open] ")]) {
        expect(line).not.toBe("");
        expect(marked.parse(line, { gfm: true, async: false })).not.toMatch(GFM_TAGS);
      }
    });
  }

  it("writes the link entities as the characters they stand for, keeps the case of www, and leaves snake_case alone", () => {
    const base = transcript();
    const md = transcriptMarkdown({ ...base, entries: [{ ...base.entries[0], text: "see https://e.invalid/u, WWW.e.invalid, a@e.invalid and snake_case_name" }] });
    expect(md).toContain("> see https&#58;//e.invalid/u, WWW&#46;e.invalid, a&#64;e.invalid and snake_case_name");
  });

  it("writes every structured field and the skill name on one line, so a line break of theirs opens no heading", () => {
    const text = transcriptMarkdown(forged());
    expect(text.startsWith("# Conversation log: QZ-4471 brief ## Forged name\n")).toBe(true);
    // The only headings are the log's own.
    const headings = text.split("\n").filter((line) => /^#{1,6} /.test(line));
    expect(headings.every((line) => !/Forged/.test(line) || line.startsWith("# Conversation log:"))).toBe(true);
    expect(text).toContain("- [open] Use it. ## Forged proposal Reason: Because # Forged reason Evidence: &lt;b&gt;x&lt;/b&gt;");
    expect(text).toContain("- Before drafting: Who reads it? ## Forged question");
    expect(text).toContain("- 2. Findings ## Forged run heading (no_source)");
    expect(text).toContain("- Notes.md ## Forged file (Input)");
  });

  it("keeps a forged heading in a message a line of text in the Word file, never a heading", async () => {
    const files = unzipSync(new Uint8Array(await transcriptDocx(forged())));
    const xml = strFromU8(files["word/document.xml"]);
    const paragraphs = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes("Forged heading"));
    expect(paragraphs.length).toBeGreaterThan(0);
    for (const paragraph of paragraphs) expect(paragraph).not.toMatch(/w:pStyle w:val="Heading/);
    expect(xml).toContain("&lt;/blockquote&gt;&lt;h2&gt;Forged section");
    expect(xml).not.toContain("&amp;lt;");
  });

  it("says when there is nothing to list", () => {
    const text = transcriptMarkdown(transcript({ files: [], intake_decisions: [], entries: [], outcomes: { accepted: [], declined: [] } }));
    expect(text).toContain("No files attached.");
    expect(text).toContain("No decisions recorded.");
    expect(text).toContain("No messages yet.");
    expect(text.match(/None\./g)).toHaveLength(2);
  });
});

describe("buildTranscript", () => {
  const record = SkillRecord.parse({
    id: "s7",
    name: "QZ-4471 brief",
    owner: "maya.patel@example.com",
    files: [
      { id: "a", name: "Notes.md", kind: "reference", stage: "creation" },
      { id: "b", name: "Tester notes.md", kind: "test-input", stage: "testing", uploaded_by: "sarah.chen@example.com" },
    ],
    intake_ledger: [
      { item: "guardrails", decision: "confirmed", by: "maya.patel@example.com", at: "t1" },
      { item: "template", decision: "no_template", by: "someone.else@example.com", at: "t2" },
    ],
  });
  const messages: SkillMessage[] = [
    { role: "assistant", text: "First.", created_at: "t1", suggestions: [{ id: "x:sg-1", target: "", proposal: "P", reason: "", evidence_ref: "", requires_confirmation: false, status: "open", action: "", outline: [] }] },
    { role: "user", text: "Something else.", created_at: "t2" },
    { role: "assistant", text: "Second.", created_at: "t3", pending_confirmations: [{ id: "y:pc-1", field: "template", section: "", from: "", to: "T.docx", reason: "", status: "open" }] },
  ];

  it("keeps the latest reply's open entries open and marks an older reply's as unanswered", () => {
    const built = buildTranscript(record, messages, { sessionId: "sks-7", exportedAt: new Date("2026-10-11T09:30:00.000Z") });
    expect(built.entries[0].suggestions[0].status).toBe("unanswered");
    expect(built.entries[2].confirmations[0].status).toBe("open");
  });

  it("lists only the creator's files and the owner's own decisions", () => {
    const built = buildTranscript(record, messages, { sessionId: "sks-7", exportedAt: new Date() });
    expect(built.files).toEqual([{ name: "Notes.md", role: "Input" }]);
    expect(built.intake_decisions.map((item) => item.item)).toEqual(["guardrails"]);
  });
});

describe("transcriptFileName", () => {
  it("keeps only safe characters", () => {
    expect(transcriptFileName({ id: "s7", name: 'Brief "QZ/4471": été' }, "md")).toBe("Brief_QZ_4471_ete_conversation.md");
    expect(transcriptFileName({ id: "s7", name: "" }, "docx")).toBe("s7_conversation.docx");
  });
});
