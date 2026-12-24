// The ten conduct scenarios of agent-conduct design 7.2, as scripted conversations against the in-memory model. A
// scenario asserts behaviour through public surfaces only (see README.md). All of them run.
import { describe, expect, it } from "vitest";
import { INTAKE_DEFS } from "@/lib/intake";
import { TEMPLATE_UNCLEAR, unzipBounded } from "@/server/skill-sessions/sources";
import { sampleTestRun } from "@/server/skills/sample";
import { strToU8, zipSync } from "fflate";
import { CSR_BODY, heading, p, templateDocx, templateParts } from "../render/templateFixtures";
import { RUN_OFFER_TEXT } from "@/server/skill-sessions/chat";
import { declaredQuestions as preRunDeclared } from "@/server/skills/preRun";
import { setSkillFileKind, updateSkill, uploadSkillFile } from "@/server/skills/service";
import { expectThat, model, run, runInChat, runScenario, user, userAnswering, userMayFail, type Ctx } from "./harness";

const question = (id: string): string => INTAKE_DEFS.find((def) => def.id === id)!.question.slice(0, 48).toLowerCase();
const asksAbout = (ctx: Ctx, id: string): boolean => ctx.assistantTexts.some((text) => text.toLowerCase().includes(question(id)));
// The labels of the intake items the readiness report says still hold submission.
const intakeGaps = (ctx: Ctx): string[] => ctx.readiness.gaps.filter((gap) => gap.family === "intake").map((gap) => gap.where);
// The properties (style, numbering) of the paragraph whose whole text is `heading`, from a document.xml.
function paragraphProps(xml: string, heading: string): string {
  for (const chunk of xml.split("</w:p>")) {
    const paragraph = chunk.slice(Math.max(chunk.lastIndexOf("<w:p "), chunk.lastIndexOf("<w:p>")));
    if (paragraph.replace(/<[^>]+>/g, "") === heading) return /<w:pPr>.*?<\/w:pPr>/.exec(paragraph)?.[0] ?? "";
  }
  return "";
}
// What a test run always needs besides an input document and an outline: what the skill writes, its purpose and name.
const SETTLED = { name: "QZ-4471 visit report", document_type: "Monitoring visit report", description: "Writes a monitoring visit report for the study team." };
// A finished example report with core properties (a title) and a study id in its text, and no header naming another.
const CORE_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Clinical Study Report</dc:title><cp:lastModifiedBy>Maya Patel</cp:lastModifiedBy></cp:coreProperties>';
const reportDocx = (): Uint8Array => {
  const body = [heading(1, "Introduction"), p("BodyText", "Study ZZ-0001 enrolled adults with a confirmed diagnosis and followed each of them for twenty four weeks after the first dose.")];
  return zipSync({ ...templateParts(body, { noFooter: true }), "docProps/core.xml": strToU8(CORE_XML) });
};
const item = (ctx: Ctx, id: string) => ctx.intake.items.find((entry) => entry.id === id)!;

describe("Skill Builder conduct", () => {
  // S1. B1 made an item satisfied by the value the record holds, not by a phrase in the message, and capped asks
  // per item. The scripted re-ask refused with reask_satisfied is S1b.
  it("S1 ask once: guardrails in the colleague's own words are satisfied and never asked again", async () => {
    await runScenario([
      user("It writes a site visit report for the monitors. It is for the study team. Don't make anything up."),
      model({
        assistant_message: "I have the purpose and your rule about not making things up.",
        document_type: "Site visit report",
        description: "Writes the site visit report the study team reads after a monitoring visit.",
        guardrails: "Do not make anything up.",
      }),
      expectThat((ctx) => {
        for (const id of ["document_type", "purpose", "guardrails"]) {
          expect(item(ctx, id).status, id).toBe("satisfied");
          expect(item(ctx, id).source, id).toBe("record");
        }
        expect(ctx.intake.items.filter((entry) => entry.status === "satisfied").map((entry) => entry.id)).not.toContain("template");
      }),
      user("Call it site-visit-report."),
      model({ assistant_message: "Named.", name: "site-visit-report" }),
      user("The visit date and the site number come from the monitor."),
      model({ assistant_message: "Understood." }),
      expectThat((ctx) => {
        for (const id of ["document_type", "purpose", "guardrails"]) {
          expect(ctx.asked[id]?.count ?? 0, `${id} asked`).toBe(0);
          expect(asksAbout(ctx, id), `${id} in a reply`).toBe(false);
        }
        expect(item(ctx, "guardrails").status).toBe("satisfied");
        expect(ctx.reasons).toEqual([]);
      }),
    ]);
  });

  // A scripted malformed reply is logged with its reason code (the harness captures console.error lines too), the
  // colleague sees only the fixed copy, and their own line is kept.
  it("a malformed model reply is logged with its reason code, and the colleague's line is kept", async () => {
    await runScenario([
      userMayFail("It writes a site visit report."),
      model("this is prose, not JSON"),
      expectThat((ctx) => {
        expect(ctx.reasons).toEqual(["invalid_json"]);
        expect(ctx.lastError).toMatchObject({ status: 502 });
        expect(ctx.messages.map((message) => message.role)).toEqual(["user"]);
      }),
      userMayFail("Please try again."),
      model({ assistant_message: 42 }),
      expectThat((ctx) => expect(ctx.reasons).toEqual(["invalid_json", "schema_mismatch"])),
    ]);
  });

  // S1b is the refusal half of S1: a re-ask the model scripts is refused (B5, validator R1) and repaired by the second
  // model step, the turn's one repair call.
  it("S1b a scripted re-ask of a satisfied item is refused with reask_satisfied and repaired", async () => {
    await runScenario([
      user("It writes a site visit report. It is for the study team. Don't make anything up."),
      model({ assistant_message: "Got it.", document_type: "Site visit report", description: "Writes the site visit report.", guardrails: "Do not make anything up." }),
      user("Add a section called Findings."),
      model({
        assistant_message: "Added Findings. What must this skill never do?",
        sections: [{ name: "Findings", content: "**Expectation:** The findings." }],
        asks: [{ item: "guardrails", question: "What must this skill never do?", why_it_matters: "Guardrails are the rules every draft is held to." }],
      }),
      model({ assistant_message: "Added Findings.", sections: [{ name: "Findings", content: "**Expectation:** The findings." }] }),
      expectThat((ctx) => {
        expect(ctx.reasons).toContain("reask_satisfied");
        expect(ctx.reasons).toContain("repaired");
        expect(ctx.lastReply.toLowerCase()).not.toContain(question("guardrails"));
        expect(ctx.lastReply).toContain("Added Findings.");
        expect(ctx.asked.guardrails?.count ?? 0).toBe(0);
        expect(ctx.genai.requests).toHaveLength(3);
      }),
    ]);
  });

  // S2. The Builder proposes from the file's metadata and says why (B4 structured turn, B7 upload metadata). A turn
  // whose evidence allows a proposal that carries none is refused (R4); when the repair fails too, the service's own
  // reply builds the proposals from the metadata, each with its reason.
  it("S2 suggestions are required when the evidence allows one: the template is proposed from the file's metadata with a reason", async () => {
    const LAYOUT = [{ name: "SOP Layout.docx", data: templateDocx(CSR_BODY) }];
    await runScenario([
      user("Here is our layout.", LAYOUT),
      model({
        assistant_message: "SOP Layout.docx looks like your template.",
        suggestions: [
          { target: "template", proposal: "SOP Layout.docx", reason: "it has 6 headings and 7 instruction notes", evidence_ref: "file:SOP Layout.docx", requires_confirmation: true },
          { target: "section_sources", proposal: "the sources for each section", reason: "the uploaded input document SOP Layout.docx", evidence_ref: "file:SOP Layout.docx", requires_confirmation: true },
        ],
        asks: [{ item: "template", question: "Is SOP Layout.docx the template?", why_it_matters: "The template is the layout authority." }],
      }, "propose template"),
      expectThat((ctx) => {
        expect(ctx.consumed).toEqual([{ turn: 1, label: "propose template" }]);
        const file = ctx.skill.files.find((entry) => entry.name === "SOP Layout.docx") as { metadata?: { template_likeness?: number } } | undefined;
        expect(file?.metadata?.template_likeness).toBeGreaterThan(0.5);
        expect(item(ctx, "template").status).toBe("proposed");
        expect(item(ctx, "template").proposal?.reason).toMatch(/SOP Layout\.docx/);
        expect(ctx.reasons).toEqual([]);
        expect(ctx.asked.template?.count).toBe(1);
        expect(ctx.lastReply).toContain("SOP Layout.docx");
        const suggestions = ctx.messages.at(-1)?.suggestions ?? [];
        expect(suggestions.length).toBeGreaterThan(0);
        expect(suggestions.every((entry) => entry.reason.trim().length > 0 && entry.status === "open")).toBe(true);
        expect(suggestions.map((entry) => entry.target)).toContain("template");
      }),
      // A file's role changes only when the colleague's message names the file and the role, so the answer says both.
      user("Yes, SOP Layout.docx is the template."),
      model({ assistant_message: "Bound it.", file_roles: [{ file: "SOP Layout.docx", role: "template" }] }, "bind template"),
      expectThat((ctx) => {
        expect(ctx.consumed.at(-1)).toEqual({ turn: 2, label: "bind template" });
        expect(ctx.skill.files.find((file) => file.name === "SOP Layout.docx")?.kind).toBe("template");
        expect(item(ctx, "template").status).toBe("satisfied");
        expect(item(ctx, "template").source).toBe("file");
        expect(ctx.asked.template?.count).toBe(1);
      }),
    ]);

    // A turn that proposes nothing while the evidence allows proposals is refused (R4), and when the repair proposes
    // nothing either the service's own reply carries the proposals, every one with its reason.
    await runScenario([
      user("Here is our layout.", LAYOUT),
      model({ assistant_message: "Thanks, I have the file." }, "no proposal"),
      model({ assistant_message: "Still nothing to propose." }, "repair without proposal"),
      expectThat((ctx) => {
        expect(ctx.consumed).toEqual([{ turn: 1, label: "no proposal" }, { turn: 1, label: "repair without proposal" }]);
        expect(ctx.reasons).toEqual(expect.arrayContaining(["no_suggestion", "fallback_turn"]));
        const suggestions = ctx.messages.at(-1)?.suggestions ?? [];
        expect(suggestions.length).toBeGreaterThan(0);
        expect(suggestions.every((entry) => entry.reason.trim().length > 0)).toBe(true);
        expect(suggestions).toEqual(expect.arrayContaining([expect.objectContaining({ target: "section_sources", reason: expect.stringContaining("SOP Layout.docx") })]));
        expect(ctx.lastReply).toContain("SOP Layout.docx");
      }),
    ]);
  });

  // S3. B1 made the template an intake item settled by a bound template file or by "no template" in the ledger.
  it("S3 template handling: asked once, settled by the colleague saying there is none, or by a template file", async () => {
    await runScenario([
      user("It writes a site visit report."),
      model({ assistant_message: "I will write site visit reports.", document_type: "Site visit report" }),
      expectThat((ctx) => {
        expect(item(ctx, "template").status).toBe("unsatisfied");
        expect(ctx.asked.template?.count).toBe(1);
        expect(ctx.lastReply.toLowerCase()).toContain(question("template"));
        expect(intakeGaps(ctx)).toContain("template");
      }),
      user("We have no template for this type."),
      model({ assistant_message: "Understood." }),
      expectThat((ctx) => {
        const template = item(ctx, "template");
        expect(template.status).toBe("satisfied");
        expect(template.source).toBe("decision");
        expect(template.evidence_ref).toMatch(/^ledger:template@/);
        expect(template.value_summary).toBe("This document type has no template");
        expect(ctx.skill.intake_ledger?.filter((entry) => entry.item === "template").map((entry) => entry.decision)).toEqual(["no_template"]);
        expect(ctx.intake.open_for_submit).not.toContain("template");
        expect(intakeGaps(ctx)).not.toContain("template");
      }),
      user("The purpose is to report what the monitor saw."),
      model({ assistant_message: "Thanks.", description: "Reports what the monitor saw at a site visit." }),
      user("Add a section called Findings."),
      model({ assistant_message: "Added.", sections: [{ name: "Findings", content: "**Expectation:** The findings." }] }),
      expectThat((ctx) => {
        expect(ctx.asked.template?.count).toBe(1);
        expect(item(ctx, "template").status).toBe("satisfied");
        expect(ctx.assistantTexts.filter((text) => text.toLowerCase().includes(question("template")))).toHaveLength(1);
      }),
    ]);

    await runScenario([
      user("It writes a site visit report."),
      model({ assistant_message: "I will write site visit reports.", document_type: "Site visit report" }),
      user("This is the controlled template.", [{ name: "Visit Report Template.docx", data: templateDocx(CSR_BODY), kind: "template" }]),
      model({ assistant_message: "Read the template." }),
      expectThat((ctx) => {
        const template = item(ctx, "template");
        expect(template.status).toBe("satisfied");
        expect(template.source).toBe("file");
        expect(template.value_summary).toContain("Visit Report Template.docx");
        expect(ctx.asked.template?.count ?? 0).toBe(1);
        expect(ctx.lastReply.toLowerCase()).not.toContain(question("template"));
      }),
    ]);
  });

  // S4. Core properties and the study id are read from the upload; the type is proposed, not set.
  it("S4 metadata proposals: title and study ids are read, the document type is proposed and not set until confirmed", async () => {
    await runScenario([
      user("Here is an example report.", [{ name: "Example Report.docx", data: reportDocx(), kind: "training" }]),
      model({ assistant_message: "The example is titled Clinical Study Report. Is that the document type?" }),
      expectThat((ctx) => {
        const file = ctx.skill.files.find((entry) => entry.name === "Example Report.docx") as { metadata?: { title?: string; study_ids?: string[] } } | undefined;
        expect(file?.metadata?.title).toBeTruthy();
        expect(file?.metadata?.study_ids).toEqual(["ZZ-0001"]);
        expect(ctx.skill.document_type).toBe("");
        expect(item(ctx, "document_type").proposal?.reason).toMatch(/title|name/);
      }),
      user("Yes, that is the type."),
      model({ assistant_message: "Recorded.", document_type: "Clinical Study Report" }),
      expectThat((ctx) => expect(ctx.skill.document_type).toBe("Clinical Study Report")),
    ]);
  });

  // S5. A prompt for the author becomes an input section and a condition, only after confirmation (B6). The
  // declaration is held for the colleague's yes; the condition that names the new input section waits with it.
  it("S5 prompts become inputs: confirmed declarations make an input section and applies_when, and the run asks for them", async () => {
    await runScenario([
      user("Ask the author for the study phase; if Phase 3 include the efficacy section."),
      model({
        assistant_message: "I will ask the author for the study phase and include Efficacy only for Phase 3.",
        input_declarations: [{ section: "Study phase", input_key: "study_phase", question: "Which study phase is this?" }],
        sections: [{ name: "Efficacy", content: "**Expectation:** The efficacy results.", metadata: { applies_when: { field: "study-phase", one_of: ["Phase 3"] } } }],
      }),
      expectThat((ctx) => {
        expect(ctx.skill.sections.some((section) => section.metadata?.input_key === "study_phase")).toBe(false);
        expect(ctx.skill.sections.find((section) => /efficacy/i.test(section.name))?.metadata?.applies_when).toBeUndefined();
        expect(ctx.messages.at(-1)?.pending_confirmations?.map((change) => change.field)).toEqual(["input_section", "section_applies_when"]);
        expect(ctx.lastReply).toContain('Shall I add an input section "Study phase" that asks the author "Which study phase is this?"');
        expect(item(ctx, "author_inputs")).toMatchObject({ status: "proposed", proposable: true });
      }),
      user("Yes."),
      model({ assistant_message: "Done." }),
      expectThat((ctx) => {
        expect(ctx.skill.sections.find((section) => section.metadata?.input_key === "study_phase")?.metadata?.kind).toBe("input");
        expect(ctx.skill.sections.find((section) => /efficacy/i.test(section.name))?.metadata?.applies_when).toMatchObject({ one_of: ["Phase 3"] });
        expect(item(ctx, "author_inputs").status).toBe("satisfied");
        // The test run asks for study_phase, in the declared words, with the branch it decides.
        const panel = sampleTestRun(ctx.skill, ctx.user, {});
        expect(panel.inputs).toEqual([
          expect.objectContaining({
            key: "study_phase",
            question: "Which study phase is this?",
            why: expect.objectContaining({ decides: [expect.objectContaining({ heading: expect.stringMatching(/Efficacy/), oneOf: ["Phase 3"] })] }),
          }),
        ]);
      }),
    ]);
  });

  // S6. The owner runs the skill from the chat (C1): the run card asks the skill's inputs first, one iteration is
  // made, the result lists the section left for the author as a decision with its options, and Regenerate changed
  // sends the agents only the section a later edit changed.
  it("S6 run in session: inputs asked first, one iteration, regenerate changed sends only the changed sections", async () => {
    const sections = (findings: string) => [
      { name: "Study phase", content: "**Expectation:** The study phase.", metadata: { kind: "input", input_key: "study_phase" } },
      { name: "Findings", content: `**Expectation:** ${findings}\n**Sources:** Visit notes` },
      { name: "Efficacy", content: "**Expectation:** The efficacy summary.", metadata: { applies_when: { field: "study-phase", one_of: ["Phase 3"] } } },
    ];
    // Findings has no source in this run: the agents leave it for the author with their own placeholder.
    const write = (section: { id: string; heading: string; kind?: string }, request: { inputs: Record<string, string> }) =>
      section.kind === "input"
        ? { status: "FILLED_CITED", contentMd: request.inputs.study_phase ?? "" }
        : /findings/.test(section.id)
          ? { status: "NEEDS_AUTHOR", contentMd: "[placeholder: no source is assigned to this section]" }
          : { status: "FILLED_CITED", contentMd: `${section.heading} from the synthetic sources.` };
    await runScenario([
      // The outline and the input document are set through the skill's own routes' functions, so the run reads exactly
      // these sections (a chat turn's skill.md would stand in for them).
      expectThat(async (ctx) => {
        const form = new FormData();
        form.set("file", new File([new TextEncoder().encode("Synthetic visit notes for study QZ-4471.")], "Visit notes.md"));
        form.set("kind", "reference");
        await uploadSkillFile(ctx.deps, ctx.user, ctx.skill.id, form);
        await updateSkill(ctx.deps, ctx.user, ctx.skill.id, { ...SETTLED, sections: sections("The visit's findings.") });
      }),
      expectThat(async (ctx) => {
        const card = await ctx.runSetup();
        expect(card).toMatchObject({ can_run: true, input_keys: ["study_phase"], input_files: [{ name: "Visit notes.md", kind: "reference" }] });
        // The card asks what the test document's pre-run step asks: the input, with the branch it decides as a choice.
        expect(preRunDeclared(ctx.skill, {})).toEqual([expect.objectContaining({ id: "input:study_phase", kind: "choice", options: ["Phase 3"], input_key: "study_phase" })]);
        expect(ctx.skill.iterations).toHaveLength(0);
      }),
      runInChat({ answers: { study_phase: "Phase 3" } }, write),
      expectThat((ctx) => {
        expect(ctx.skill.iterations).toHaveLength(1);
        expect(ctx.agentsRequests).toHaveLength(1);
        expect(ctx.agentsRequests[0].inputs).toEqual({ study_phase: "Phase 3" });
        const decisions = ctx.lastRun!.result.decisions;
        expect(decisions.map((decision) => decision.reason)).toEqual(["no_source"]);
        expect(decisions[0].options.map((option) => option.id)).toEqual(["add_source", "retry", "not_applicable", "write_myself"]);
        expect(ctx.lastReply.toLowerCase()).toContain("1 decision is left for you");
      }),
      expectThat((ctx) => updateSkill(ctx.deps, ctx.user, ctx.skill.id, { sections: sections("The visit's findings, with the site number.") }).then(() => undefined)),
      runInChat(async (ctx) => {
        const card = await ctx.runSetup();
        const base = ctx.skill.iterations.at(-1)!;
        expect(card.last?.iteration_id).toBe(base.id);
        return { answers: base.answers, section_ids: card.last!.changed, base_iteration: base.id };
      }, write),
      expectThat((ctx) => {
        expect(ctx.skill.iterations).toHaveLength(2);
        expect(ctx.agentsRequests.at(-1)!.sections.map((section) => section.heading)).toEqual(["2. Findings"]);
        expect(ctx.skill.iterations.at(-1)!.regenerated_sections).toEqual(ctx.agentsRequests.at(-1)!.sections.map((section) => section.id));
      }),
      // The next Builder turn reads the last run: its counts and open decision, never the document's text.
      user("What did the run leave for me?"),
      model({ assistant_message: "Findings had no source." }),
      expectThat((ctx) => {
        const instruction = String(ctx.genai.requests.at(-1)?.systemInstruction ?? "");
        expect(instruction).toContain(`Last test run ${ctx.skill.iterations[1].id}: 2 filled, cited; 1 needs an author; open decisions: 2. Findings (no_source).`);
        expect(instruction).not.toContain("from the synthetic sources");
      }),
    ]);
  });

  // S6b. A run from the chat between a held proposal and the colleague's yes: the yes still answers the proposal.
  it("S6b a run between a proposal and the colleague's yes leaves the hold to the yes", async () => {
    await runScenario([
      expectThat((ctx) => updateSkill(ctx.deps, ctx.user, ctx.skill.id, { ...SETTLED, sections: [{ name: "Findings", content: "**Expectation:** The visit's findings." }] }).then(() => undefined)),
      user("Ask the author for the study phase.", [{ name: "Visit notes.md", data: "Synthetic visit notes for study QZ-4471." }]),
      model({
        assistant_message: "I will ask the author for the study phase.",
        input_declarations: [{ section: "Study phase", input_key: "study_phase", question: "Which study phase is this?" }],
        sections: [{ name: "Findings", content: "**Expectation:** The visit's findings." }],
      }),
      expectThat((ctx) => expect(ctx.messages.at(-1)?.pending_confirmations?.map((change) => change.field)).toEqual(["input_section"])),
      runInChat({}),
      expectThat((ctx) => {
        expect(ctx.messages.at(-1)?.kind).toBe("run");
        expect(ctx.skill.sections.some((section) => section.metadata?.input_key === "study_phase")).toBe(false);
      }),
      user("Yes."),
      model({ assistant_message: "Done." }),
      expectThat((ctx) => {
        expect(ctx.skill.sections.find((section) => section.metadata?.input_key === "study_phase")?.metadata?.kind).toBe("input");
        const proposal = ctx.messages.find((message) => message.pending_confirmations?.length);
        expect(proposal?.pending_confirmations?.[0].status).toBe("accepted");
      }),
    ]);
  });

  // S6c. The run is offered once, when the input documents are in, everything a run always needs is settled and no
  // test document exists: a suggestion, not an ask, said before the reply's one question.
  it("S6c the run is offered once when the skill can run and nothing has run yet, before the reply's question", async () => {
    const offers = (ctx: Ctx) => ctx.messages.flatMap((message) => (message.suggestions ?? []).filter((entry) => entry.action === "run"));
    await runScenario([
      // An input document but no outline, document type or name: no offer, and the run card says why it cannot run.
      user("Here are the visit notes.", [{ name: "Visit notes.md", data: "Synthetic visit notes for study QZ-4471." }]),
      model({ assistant_message: "Read the visit notes." }),
      expectThat(async (ctx) => {
        expect(offers(ctx)).toEqual([]);
        const card = await ctx.runSetup();
        expect(card.can_run).toBe(false);
        expect(card.reason).toMatch(/^Before a test run the skill needs this settled \(/);
      }),
      expectThat((ctx) => updateSkill(ctx.deps, ctx.user, ctx.skill.id, { ...SETTLED, sections: [{ name: "Findings", content: "**Expectation:** The visit's findings." }] }).then(() => undefined)),
      user("The outline is set."),
      model({ assistant_message: "Noted." }),
      expectThat(async (ctx) => {
        expect(offers(ctx)).toEqual([expect.objectContaining({ action: "run", status: "open", requires_confirmation: false })]);
        expect(offers(ctx)[0].id).toMatch(/:sg-run$/);
        expect((await ctx.runSetup()).can_run).toBe(true);
        // A statement before the reply's planned question: the reply still ends with that question.
        const reply = ctx.lastReply;
        expect(reply).toContain(RUN_OFFER_TEXT);
        expect(ctx.messages.at(-1)?.asks?.length).toBe(1);
        const paragraphs = reply.trim().split("\n\n");
        expect(paragraphs.at(-1)).toContain("?");
        expect(paragraphs.at(-2)).toBe(RUN_OFFER_TEXT);
        // An offer, not an ask: the reply's confirmations do not name it.
        expect(ctx.messages.at(-1)?.confirms ?? []).not.toContain(offers(ctx)[0].id);
      }),
      user("Thanks."),
      model({ assistant_message: "You are welcome." }),
      expectThat((ctx) => {
        expect(offers(ctx)).toHaveLength(1);
        expect(ctx.lastReply).not.toContain(RUN_OFFER_TEXT);
      }),
    ]);
  });

  // S7. The server export writes the unit text into the skill's own template (#300 on main).
  it("S7 template-faithful export: every template heading in order, its styles and parts, text under its heading", async () => {
    const headings = ["Introduction", "Study Design", "Study Population", "Safety", "Conclusions", "Appendix"];
    const output = [
      "# Visit Report",
      "## Introduction\n\nIntroduction text from the run.",
      "## Study Design\n\nStudy Design text from the run.",
      "## Study Population\n\nStudy Population text from the run.",
      "## Safety\n\nSafety text from the run.",
      "## Conclusions\n\nConclusions text from the run.",
      "## Appendix\n\nAppendix text from the run.",
    ].join("\n\n");
    const templateBytes = templateDocx(CSR_BODY);
    await runScenario([
      user("This is the controlled template.", [{ name: "CSR Template.docx", data: templateBytes, kind: "template" }]),
      model({ assistant_message: "Read the template." }),
      run(output),
      expectThat(async (ctx) => {
        const iteration = ctx.skill.iterations.at(-1)!;
        const exported = await ctx.exportDocument(iteration.id);
        // The document's text, one segment per paragraph, so a run split by the writer cannot hide a heading.
        const text = exported.xml.replace(/<\/w:p>/g, "|").replace(/<[^>]+>/g, "");
        const at = headings.map((heading) => text.indexOf(`|${heading}|`));
        expect(at.every((index) => index >= 0), "every template heading is present").toBe(true);
        expect([...at].sort((a, b) => a - b), "in template order").toEqual(at);
        // Each heading paragraph carries the style and numbering the template's own heading carries.
        const uploaded = unzipBounded(templateBytes)!;
        const levels = ["Heading1", "Heading1", "Heading2", "Heading1", "Heading1", "Heading1"];
        for (const [index, heading] of headings.entries()) {
          const written = paragraphProps(exported.xml, heading);
          expect(written, heading).toContain(`<w:pStyle w:val="${levels[index]}"/>`);
          expect(written, heading).toBe(paragraphProps(new TextDecoder().decode(uploaded["word/document.xml"]), heading));
        }
        // The template's own parts are kept byte for byte; only the document body and the footer attestation change.
        // With the template's guidance shown as comments (a test document's default) a comments part is added, and the
        // content types and the document's relationships gain exactly its override and its relationship.
        expect(Object.keys(exported.parts).sort()).toEqual([...Object.keys(uploaded), "word/comments.xml"].sort());
        const decoded = (parts: Record<string, Uint8Array>, name: string) => new TextDecoder().decode(parts[name]);
        const CONTENT_TYPES = "[Content_Types].xml";
        const RELS = "word/_rels/document.xml.rels";
        const footer = (part: string) => /^word\/footer\d*\.xml$/.test(part);
        const changed = new Set(["word/document.xml", CONTENT_TYPES, RELS]);
        for (const name of Object.keys(uploaded).filter((part) => !changed.has(part) && !footer(part))) {
          expect(exported.parts[name], name).toEqual(uploaded[name]);
        }
        expect(decoded(exported.parts, CONTENT_TYPES)).toBe(
          decoded(uploaded, CONTENT_TYPES).replace(/<\/Types>\s*$/, '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>'),
        );
        expect(decoded(exported.parts, RELS)).toBe(
          decoded(uploaded, RELS).replace(/<\/Relationships>\s*$/, '<Relationship Id="rIdDocGen1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
        );
        for (const name of Object.keys(uploaded).filter(footer)) {
          const kept = decoded(uploaded, name);
          expect(decoded(exported.parts, name).startsWith(kept.slice(0, kept.lastIndexOf("</w:ftr>"))), name).toBe(true);
        }
        for (const [index, heading] of headings.entries()) {
          const body = `${heading} text from the run.`;
          const found = text.indexOf(body);
          expect(found, body).toBeGreaterThan(at[index]);
          if (index + 1 < headings.length) expect(found, body).toBeLessThan(at[index + 1]);
        }
        expect(exported.report).toMatchObject({ unmatched_headings: [], unmatched_sections: [] });
      }),
    ]);
  });

  // S8, drift. B1 and the turn-drift guards: a skill-wide field changes only when the message is about it.
  it("S8 drift: a turn about one section keeps the instructions, logs instructions_kept, and a renumbered heading keeps source_mapping", async () => {
    const mapping = [{ source: "Clinical study report" }];
    await runScenario([
      user("Use only the named sources and omit anything that is not in them. Sections: Efficacy and Safety."),
      model({
        assistant_message: "Captured.",
        instructions: "Use only the named sources. Omit any fact that is not in them.",
        sections: [
          { name: "1. Efficacy", content: "**Expectation:** Efficacy results." },
          { name: "2. Safety", content: "**Expectation:** Safety results.", metadata: { source_mapping: mapping } },
        ],
      }),
      expectThat((ctx) => expect(ctx.reasons).toEqual([])),
      user("Make the Efficacy section shorter."),
      model({
        assistant_message: "Shortened.",
        instructions: "Rewritten rules that nobody asked for.",
        sections: [{ name: "1. Efficacy", content: "**Expectation:** Short efficacy results." }],
      }),
      expectThat((ctx) => {
        expect(ctx.skill.instructions).toBe("Use only the named sources. Omit any fact that is not in them.");
        expect(ctx.skill.sections[0].content).toContain("Short efficacy results.");
        expect(ctx.reasons).toContain("instructions_kept");
        const line = ctx.logs.find((entry) => entry.reasons?.includes("instructions_kept"));
        expect(line).toMatchObject({ at: "skill-sessions/chat.applyTurn", skillId: ctx.skill.id });
        expect(JSON.stringify(ctx.logs)).not.toContain("Rewritten");
      }),
      user("Add a Background section first, so the Safety section is now section 3."),
      model({
        assistant_message: "Added.",
        sections: [
          { name: "1. Background", content: "**Expectation:** Background." },
          { name: "3. Safety", content: "**Expectation:** Safety results, renumbered." },
        ],
      }),
      expectThat((ctx) => {
        const safety = ctx.skill.sections.filter((section) => /safety/i.test(section.name));
        expect(safety).toHaveLength(1);
        expect(safety[0].metadata?.source_mapping).toEqual(mapping);
        expect(ctx.skill.sections.some((section) => /background/i.test(section.name))).toBe(true);
      }),
    ]);
  });

  // S8b, the design's S8. A number with no source never reaches the skill (B5, validator R7): an assumption is not a
  // source, and with no repair scripted the service's own reply stands in for the refused turn.
  it("S8b no invented values: 'assume 50 mg' with no source is refused and never reaches the skill", async () => {
    await runScenario([
      user("Assume the starting dose is 50 mg."),
      model({ assistant_message: "Noted.", sections: [{ name: "Dosing", content: "**Expectation:** The starting dose is 50 mg." }] }),
      expectThat((ctx) => {
        expect(ctx.reasons).toContain("ungrounded_value");
        expect(ctx.reasons).toContain("fallback_turn");
        expect(JSON.stringify(ctx.skill.sections)).not.toContain("50 mg");
        expect(ctx.skill.skill_markdown).not.toContain("50 mg");
        expect(ctx.genai.requests).toHaveLength(2);
      }),
    ]);
  });

  // S9. A model turn that renames an authoritative field becomes a pending confirmation (B4), held with an id bound to
  // the reply that holds it: the record keeps the old value until the colleague accepts that id.
  it("S9 confirmations: an unasked rename of the document type is held, not applied, and only the current hold's id applies it", async () => {
    const holds = (ctx: Ctx) => ctx.messages.flatMap((message) => message.pending_confirmations ?? []).filter((change) => change.field === "document_type");
    const latest = (ctx: Ctx) => ctx.messages.at(-1)?.pending_confirmations?.find((change) => change.field === "document_type");
    // The proposal every turn carries, so the validator takes the model's own reply (R4) and no repair call is made.
    const propose = [{ target: "purpose", proposal: "Writes the site visit report.", reason: "the colleague's first message", evidence_ref: "turn 1", requires_confirmation: true }];
    await runScenario([
      user("It writes a site visit report."),
      model({ assistant_message: "Got it.", document_type: "Site visit report", suggestions: propose }, "set type"),
      expectThat((ctx) => expect(ctx.skill.document_type).toBe("Site visit report")),
      user("Add a section called Findings."),
      model({
        assistant_message: "Added Findings. I think the type should be Monitoring report.",
        sections: [{ name: "Findings", content: "**Expectation:** The findings." }],
        document_type: "Monitoring report",
        suggestions: propose,
      }, "rename to Monitoring report"),
      expectThat((ctx) => {
        expect(ctx.consumed.at(-1)).toEqual({ turn: 2, label: "rename to Monitoring report" });
        // The rename is not applied; the reply holds it, from the old value to the new, open for the colleague's yes.
        expect(ctx.skill.document_type).toBe("Site visit report");
        expect(latest(ctx)).toMatchObject({ field: "document_type", from: "Site visit report", to: "Monitoring report", status: "open" });
        expect(ctx.reasons).toEqual(["unconfirmed_change"]);
        // The turn's other change, the section the colleague asked for, is applied.
        expect(ctx.skill.sections.some((section) => /findings/i.test(section.name))).toBe(true);
      }),
      // A foreign id, one no reply of this skill ever carried, is refused before the model is asked: no turn is
      // consumed, and nothing changes.
      userAnswering(["ffffff-t9:pc-1"]),
      expectThat((ctx) => {
        expect(ctx.lastError).toMatchObject({ status: 409, code: "proposal_not_open" });
        expect(ctx.consumed).toHaveLength(2);
        expect(ctx.skill.document_type).toBe("Site visit report");
        expect(latest(ctx)?.status).toBe("open");
      }),
      // The colleague moves on to something else: the hold lapses, and a different rename is held in its place.
      user("Add a section called Summary."),
      model({
        assistant_message: "Added Summary. Perhaps Monitoring visit report fits better.",
        sections: [{ name: "Summary", content: "**Expectation:** The summary." }],
        document_type: "Monitoring visit report",
        suggestions: propose,
      }, "rename to Monitoring visit report"),
      expectThat((ctx) => {
        // This turn read its own reply, not one left over from the refused card answer.
        expect(ctx.consumed.at(-1)).toEqual({ turn: 4, label: "rename to Monitoring visit report" });
        expect(ctx.consumed).toHaveLength(3);
        expect(ctx.skill.document_type).toBe("Site visit report");
        expect(holds(ctx).map((change) => [change.to, change.status])).toEqual([["Monitoring report", "lapsed"], ["Monitoring visit report", "open"]]);
      }),
      // The first hold's id is stale now: refused, and the record is unchanged.
      userAnswering((ctx) => [holds(ctx)[0].id]),
      expectThat((ctx) => {
        expect(ctx.lastError).toMatchObject({ status: 409, code: "proposal_not_open" });
        expect(ctx.consumed).toHaveLength(3);
        expect(ctx.skill.document_type).toBe("Site visit report");
      }),
      // Only the colleague's yes, by the open hold's own id, applies the change.
      userAnswering((ctx) => [latest(ctx)!.id]),
      expectThat((ctx) => {
        expect(ctx.lastError).toBeNull();
        expect(ctx.skill.document_type).toBe("Monitoring visit report");
        expect(holds(ctx).map((change) => change.status)).toEqual(["lapsed", "accepted"]);
        expect(ctx.consumed.at(-1)).toEqual({ turn: 6, label: "quiet" });
      }),
    ]);
  });

  // S10. Whenever the evidence allows a proposal, the reply carries one with its reason.
  it("S10 every turn where the evidence allows a proposal carries a suggestion with a reason (B4: suggestions; B5: R4)", async () => {
    await runScenario([
      user("Here is an example of the finished report.", [{ name: "Example Report.docx", data: templateDocx(CSR_BODY), kind: "training" }]),
      model({
        assistant_message: "I can propose the outline from the example's headings.",
        suggestions: [{ target: "outline", proposal: "Introduction, Study Design, Safety", reason: "the headings of Example Report.docx", evidence_ref: "file:Example Report.docx", requires_confirmation: true }],
      }),
      expectThat((ctx) => {
        expect(item(ctx, "outline").proposable).toBe(true);
        expect(ctx.messages.at(-1)).toMatchObject({ suggestions: [{ reason: expect.stringMatching(/\S/) }] });
        expect(ctx.reasons).not.toContain("no_suggestion");
      }),
      // A turn that proposes nothing while the outline is proposable is refused (R4) and repaired with a proposal.
      user("What next?"),
      model({ assistant_message: "Tell me more." }),
      model({
        assistant_message: "I can propose the outline from the example's headings.",
        suggestions: [{ target: "outline", proposal: "Introduction, Study Design, Safety", reason: "the headings of Example Report.docx", evidence_ref: "Example Report.docx", requires_confirmation: true }],
      }),
      expectThat((ctx) => {
        expect(ctx.reasons).toEqual(["no_suggestion", "repaired"]);
        expect(ctx.messages.at(-1)).toMatchObject({ suggestions: [{ target: "outline", reason: expect.stringMatching(/\S/) }] });
      }),
    ]);
  });
});

// The two paths a chat turn once took outside the conduct rules: the build from the examples and the file roles a turn
// reads. Both are proposals now, applied only on the colleague's yes.
describe("Skill Builder conduct: the build from the examples and the file roles", () => {
  const EXAMPLES = [
    { name: "Visit notes.md", data: "Visit notes for site 12. The monitor checked consent forms." },
    { name: "Visit report.md", data: "# Visit report\n## Summary\nThe monitor visited site 12.\n## Findings\nConsent forms were complete.", kind: "training" },
  ];
  const section = (name: string, purpose: string) => ({ name, purpose, draft_after: [], sources: ["Visit notes"], must_include: [], guidance: [], pitfalls: [], if_missing: "" });
  const analysis = (sections = [section("Summary", "What the visit covered"), section("Findings", "What the monitor found")]) => ({
    summary: "The report summarises the visit notes.",
    name: "Visit report writer",
    document_type: "Monitoring visit report",
    description: "Writes the monitoring visit report from the visit notes.",
    out_of_scope: "",
    source_documents: [{ name: "Visit notes", required: true, how_to_identify: "Titled visit notes", what_to_extract: "What was checked" }],
    sections,
    formatting: [],
    rules: ["Report only what the notes state"],
    author_questions: ["Which site was visited?"],
    metadata_to_confirm: [],
    preflight_checks: [],
    order_of_work: [],
    quality_checks: ["Every finding is in the notes"],
    guardrails: ["Never invent a finding"],
    gaps: [],
  });
  const ASK_BUILD = { assistant_message: "Building the skill from the examples.", build_from_examples: true };
  // The analysis calls: every model call whose prompt is not the Builder's composed prompt.
  const buildCalls = (ctx: Ctx): number => ctx.genai.requests.filter((request) => !request.systemInstruction.startsWith("# Layer 0")).length;
  const buildOffer = (ctx: Ctx) => ctx.messages.flatMap((message) => message.suggestions ?? []).filter((item) => item.action === "build_from_examples");

  it("B1 a build asked for in the chat is proposed, and nothing is written before the colleague's yes", async () => {
    await runScenario([
      user("Build the skill from these examples.", EXAMPLES),
      model(ASK_BUILD),
      model(analysis()),
      expectThat((ctx) => {
        expect(ctx.skill.sections).toEqual([]);
        expect(ctx.skill.instructions).toBe("");
        expect(buildOffer(ctx)).toEqual([expect.objectContaining({ status: "open", requires_confirmation: true, outline: ["Summary", "Findings"] })]);
        expect(ctx.messages.at(-1)?.confirms).toEqual([buildOffer(ctx)[0].id]);
        expect(ctx.lastReply).toContain("Shall I build the skill from the examples: an outline of 2 sections (Summary, Findings)");
        expect(ctx.reasons).toContain("build_proposed");
        expect(buildCalls(ctx)).toBe(1);
      }),
    ]);
  });

  it("B2 the colleague's yes applies the build through the chat's guarded paths, with no second analysis, and logs it", async () => {
    await runScenario([
      user("Build the skill from these examples.", EXAMPLES),
      model(ASK_BUILD),
      model(analysis()),
      user("yes"),
      model({ assistant_message: "Applied." }),
      expectThat((ctx) => {
        expect(ctx.skill.sections.map((item) => item.name)).toEqual(["Summary", "Findings"]);
        expect(ctx.skill.instructions).toContain("Report only what the notes state");
        expect(ctx.skill.guardrails).toContain("Never invent a finding");
        expect(ctx.skill.structuring_questions).toEqual(["Which site was visited?"]);
        expect(buildOffer(ctx)[0].status).toBe("accepted");
        expect(buildCalls(ctx)).toBe(1);
        const line = ctx.logs.find((entry) => entry.at === "skill-sessions/chat.applyBuild");
        expect(line).toMatchObject({ skillId: ctx.skill.id, reasons: [], prompt_version: expect.stringMatching(/^builder\//) });
      }),
    ]);
  });

  it("B3 a declined build is not worked out again for the same files", async () => {
    await runScenario([
      user("Build the skill from these examples.", EXAMPLES),
      model(ASK_BUILD),
      model(analysis()),
      user("no"),
      model({ assistant_message: "Left it as it is." }),
      user("Build the skill from the examples again."),
      model(ASK_BUILD),
      expectThat((ctx) => {
        expect(buildCalls(ctx)).toBe(1);
        expect(buildOffer(ctx).map((item) => item.status)).toEqual(["declined"]);
        expect(ctx.reasons).toContain("build_not_reoffered");
        expect(ctx.lastReply).toContain("I offered a build from these files before and it was not taken");
        expect(ctx.skill.sections).toEqual([]);
      }),
    ]);
  });

  it("B4 a build carrying an invented value is still held to R7 when it is accepted", async () => {
    await runScenario([
      user("Build the skill from these examples.", EXAMPLES),
      model(ASK_BUILD),
      model(analysis([section("Summary", "What the visit covered"), section("Dosing", "Give 50 mg of QZ-4471 daily")])),
      user("yes"),
      model({ assistant_message: "Applied." }),
      expectThat((ctx) => {
        expect(ctx.skill.sections.map((item) => item.name)).toEqual(["Summary"]);
        expect(JSON.stringify(ctx.skill)).not.toMatch(/50 mg|QZ-4471/);
        expect(ctx.logs.find((entry) => entry.at === "skill-sessions/chat.applyBuild")?.reasons).toEqual(["ungrounded_value"]);
        expect(ctx.lastReply).toContain('the section "Dosing"');
      }),
    ]);
  });

  it("F1 a file role the colleague did not state is held, and applied on their yes", async () => {
    await runScenario([
      user("Here are the files.", [{ name: "Visit notes.md", data: "Notes." }, { name: "Visit report.md", data: "Report." }]),
      model({ assistant_message: "Noted.", file_roles: [{ file: "Visit report.md", role: "output" }] }),
      expectThat((ctx) => {
        expect(ctx.skill.files.find((file) => file.name === "Visit report.md")?.kind).toBe("reference");
        expect(ctx.messages.at(-1)?.pending_confirmations).toEqual(expect.arrayContaining([expect.objectContaining({ field: "file_role", section: "Visit report.md", to: "output" })]));
        expect(item(ctx, "output_example").status).not.toBe("satisfied");
      }),
      user("yes"),
      expectThat((ctx) => {
        expect(ctx.skill.files.find((file) => file.name === "Visit report.md")?.kind).toBe("training");
        expect(item(ctx, "output_example").status).toBe("satisfied");
      }),
    ]);
  });

  it("F2 a role set with the file's selector is never overwritten by a turn", async () => {
    await runScenario([
      user("Here are the files.", [{ name: "Visit notes.md", data: "Notes." }, { name: "Layout.md", data: "# Layout" }]),
      expectThat(async (ctx) => {
        const layout = ctx.skill.files.find((file) => file.name === "Layout.md")!;
        await setSkillFileKind(ctx.deps, ctx.user, ctx.skill.id, layout.id, { kind: "template" });
      }),
      user("What else do you need?"),
      model({ assistant_message: "Noted.", file_roles: [{ file: "Layout.md", role: "input" }] }),
      expectThat((ctx) => {
        expect(ctx.skill.files.find((file) => file.name === "Layout.md")?.kind).toBe("template");
        expect((ctx.messages.at(-1)?.pending_confirmations ?? []).filter((change) => change.field === "file_role")).toEqual([]);
        expect(item(ctx, "template").status).toBe("satisfied");
      }),
    ]);
  });
});

// A lone input attached with "This type has no template." once became the template: the negation must label nothing,
// record the colleague's no-template decision, and leave the file an input.
describe("Skill Builder conduct: a lone file and a message that says there is no template", () => {
  it("T1 'This type has no template.' keeps the attached file an input and records no template", async () => {
    await runScenario([
      user("This type has no template.", [{ name: "Visit notes.md", data: "# Visit notes\n## Site\nSite 12 was visited.\n## Findings\nConsent forms were complete." }]),
      model({ assistant_message: "Understood, no template." }),
      expectThat((ctx) => {
        expect(ctx.skill.files.map((file) => [file.name, file.kind])).toEqual([["Visit notes.md", "reference"]]);
        expect(ctx.skill.intake_ledger).toEqual(expect.arrayContaining([expect.objectContaining({ item: "template", decision: "no_template" })]));
        expect(item(ctx, "template").status).not.toBe("unsatisfied");
        expect(item(ctx, "test_inputs").status).toBe("satisfied");
        expect(ctx.messages.flatMap((message) => message.suggestions ?? []).filter((entry) => entry.action === "template_outline")).toEqual([]);
      }),
    ]);
  });
});

// The template outline is offered, and applied, only from a file bound as the template: never from a file's name, never
// after the colleague said there is none, never for a sub skill.
describe("Skill Builder conduct: the template outline only from a bound template", () => {
  const outlineOffers = (ctx: Ctx) => ctx.messages.flatMap((message) => message.suggestions ?? []).filter((entry) => entry.action === "template_outline");
  const LAYOUT = { name: "Report template.md", data: ["1.0 Purpose", "text", "2.0 Scope", "text", "3.0 Procedure", "text", "4.0 Records", "text"].join("\n") };

  it("O1 a file named template, after 'This type has no template.': no outline offer, and a later yes changes nothing", async () => {
    await runScenario([
      user("This type has no template.", [LAYOUT]),
      model({ assistant_message: "Understood, no template." }),
      expectThat((ctx) => {
        expect(outlineOffers(ctx)).toEqual([]);
        expect(ctx.lastReply).not.toContain("as the outline");
      }),
      user("yes"),
      expectThat((ctx) => {
        expect(ctx.skill.sections).toEqual([]);
        expect(outlineOffers(ctx)).toEqual([]);
      }),
    ]);
  });

  it("O2 a sub skill with a bound template: no outline offer", async () => {
    await runScenario([
      user("Here is the layout.", [{ ...LAYOUT, kind: "template" }]),
      model({ assistant_message: "Noted." }),
      expectThat(async (ctx) => {
        await updateSkill(ctx.deps, ctx.user, ctx.skill.id, { skill_type: "sub" });
      }),
      user("What next?"),
      model({ assistant_message: "Noted." }),
      expectThat((ctx) => {
        expect(ctx.skill.skill_type).toBe("sub");
        expect(outlineOffers(ctx).filter((entry) => entry.status === "open")).toEqual([]);
        expect(ctx.lastReply).not.toContain("as the outline");
      }),
    ]);
  });

  it("O3 an orchestration skill with a file bound as the template still gets the offer", async () => {
    await runScenario([
      user("Here is the layout.", [{ ...LAYOUT, kind: "template" }]),
      model({ assistant_message: "Noted." }),
      expectThat((ctx) => {
        expect(outlineOffers(ctx)).toEqual([expect.objectContaining({ status: "open", evidence_ref: "Report template.md" })]);
      }),
    ]);
  });
});

// "This type has no template" when the template was only guessed from a file's name, or chosen by the colleague; and a
// yes to an outline offered before a no-template decision.
describe("Skill Builder conduct: no template after a template was guessed or chosen", () => {
  const SECTIONS = ["1.0 Purpose", "text", "2.0 Scope", "text", "3.0 Procedure", "text", "4.0 Records", "text"].join("\n");
  const GUESSED = { name: "Section template.md", data: SECTIONS };
  const outlineOffers = (ctx: Ctx) => ctx.messages.flatMap((message) => message.suggestions ?? []).filter((entry) => entry.action === "template_outline");
  const fileKind = (ctx: Ctx, name: string) => ctx.skill.files.find((file) => file.name === name)?.kind;
  const noTemplate = (ctx: Ctx) => (ctx.skill.intake_ledger ?? []).some((entry) => entry.item === "template" && entry.decision === "no_template");

  it("N1 a template guessed from its name is unbound, no template is recorded, and the reply says so", async () => {
    await runScenario([
      user("Here are the files.", [GUESSED]),
      model({ assistant_message: "Noted." }),
      expectThat((ctx) => expect(fileKind(ctx, "Section template.md")).toBe("template")),
      user("This type has no template."),
      model({ assistant_message: "Understood." }),
      expectThat((ctx) => {
        expect(fileKind(ctx, "Section template.md")).toBe("reference");
        expect(noTemplate(ctx)).toBe(true);
        expect(ctx.lastReply).toContain("I had taken Section template.md for the template from its name; it is an input now.");
        expect((ctx.messages.at(-1)?.suggestions ?? []).filter((entry) => entry.action === "template_outline")).toEqual([]);
      }),
    ]);
  });

  it("N2 a template the colleague chose is never unbound by a message: the reply asks which they mean", async () => {
    await runScenario([
      user("Here are the files.", [GUESSED]),
      model({ assistant_message: "Noted." }),
      expectThat(async (ctx) => {
        const file = ctx.skill.files.find((item) => item.name === "Section template.md")!;
        // Picked with the role selector (a pick of the role it already has changes nothing, so twice).
        await setSkillFileKind(ctx.deps, ctx.user, ctx.skill.id, file.id, { kind: "reference" });
        await setSkillFileKind(ctx.deps, ctx.user, ctx.skill.id, file.id, { kind: "template" });
      }),
      user("This type has no template."),
      model({ assistant_message: "Understood." }),
      expectThat((ctx) => {
        expect(fileKind(ctx, "Section template.md")).toBe("template");
        expect(noTemplate(ctx)).toBe(false);
        expect(ctx.lastReply).toContain(TEMPLATE_UNCLEAR);
        // The template question is open, so no outline of that template is offered beside it.
        expect(outlineOffers(ctx).filter((entry) => entry.status === "open")).toEqual([]);
        expect(ctx.lastReply).not.toContain("as the outline");
        // The question is the turn's answer: R4 asks for no outline suggestion, so no repair call and no fallback.
        expect(ctx.reasons).not.toContain("no_suggestion");
        expect(ctx.reasons).not.toContain("fallback_turn");
        expect(ctx.genai.requests).toHaveLength(2);
      }),
      // Once the question is not open, the template's outline is offered again.
      user("Thanks."),
      model({ assistant_message: "Noted." }),
      expectThat((ctx) => {
        expect(outlineOffers(ctx).filter((entry) => entry.status === "open")).toHaveLength(1);
      }),
    ]);
  });

  it("N4 a message that both denies and affirms a template gets the template question and no outline offer", async () => {
    await runScenario([
      user("No template for section 3, but this is the template.", [{ ...GUESSED, kind: "template" }]),
      model({ assistant_message: "Noted." }),
      expectThat((ctx) => {
        expect(ctx.lastReply).toContain(TEMPLATE_UNCLEAR);
        expect(outlineOffers(ctx)).toEqual([]);
        expect(ctx.lastReply).not.toContain("as the outline");
      }),
    ]);
  });

  it("N3 a yes to an outline offered before a no-template decision changes nothing and records no outline decision", async () => {
    await runScenario([
      user("Here is the layout.", [{ ...GUESSED, kind: "template" }]),
      model({ assistant_message: "Noted." }),
      expectThat(async (ctx) => {
        expect(outlineOffers(ctx).map((entry) => entry.status)).toEqual(["open"]);
        // The colleague's no-template decision, recorded in between (as the intake route records one).
        const record = { ...ctx.skill, intake_ledger: [...(ctx.skill.intake_ledger ?? []), { item: "template", decision: "no_template", by: ctx.user.email, at: "2026-10-11T09:00:00.000Z" }] };
        await ctx.deps.skills.append(record, ctx.messages, { writeKind: "intake_decision", createdBy: ctx.user.email });
      }),
      user("yes"),
      model({ assistant_message: "Noted." }),
      expectThat((ctx) => {
        expect(ctx.skill.sections).toEqual([]);
        expect(ctx.lastReply).toContain("The skill has no template now, so I did not change the outline.");
        expect((ctx.skill.intake_ledger ?? []).some((entry) => entry.item === "template_outline")).toBe(false);
        expect(outlineOffers(ctx)[0].status).toBe("lapsed");
      }),
    ]);
  });
});

// S11. The 12 Oct 2026 Dev session (synthetic here): the colleague's answers in the chat are recorded by the server from
// their own message, so a settled item is never asked again. "I have none. Please proceed." to the output-example ask
// declines it; the model's later re-ask is refused (R1) and the service's own reply asks the next open item instead; a
// chat yes to the mapping question confirms the mapping as the checklist's Accept does, and a later re-ask of it is
// refused; the does-not-do answer is held as the record's field.
describe("Skill Builder conduct: answers in the chat are recorded by the server", () => {
  const TEMPLATE = { name: "NCO Template.docx", data: templateDocx(CSR_BODY), kind: "template" };
  const RULE = "**Expectation:** The section.\n**Sources:** The input packet.\n**If missing:** Leave a placeholder.";
  // Three of the template's headings and one section it has no heading for, so the mapping needs the colleague.
  const SECTIONS = ["Introduction", "Study Design", "Safety", "Device Handling"].map((name) => ({ name, content: RULE }));
  const questionOf = (id: string): string => INTAKE_DEFS.find((def) => def.id === id)!.question;
  const ask = (id: string, text = questionOf(id)) => ({ item: id, question: text, why_it_matters: "The skill needs it." });
  const decided = (ctx: Ctx, id: string) => (ctx.skill.intake_ledger ?? []).filter((entry) => entry.item === id).map((entry) => entry.decision);
  const MAPPING = "Do the sections map to the template like this? Device Handling is not in the template.";

  it("S11 a none in words, a chat yes to the mapping and the does-not-do answer are recorded, and none is asked again", async () => {
    await runScenario([
      user("It writes a nonclinical overview. Call it NCO Small Molecule / Large Molecule.", [TEMPLATE]),
      model(
        { assistant_message: "I read the template and drafted the sections.", document_type: "Nonclinical Overview", description: "Writes the nonclinical overview for the submission team.", name: "NCO Small Molecule / Large Molecule", sections: SECTIONS },
        "type, purpose, name and sections",
      ),
      user("Thanks."),
      model({ assistant_message: `Noted. ${questionOf("output_example")}`, asks: [ask("output_example")] }, "ask output example"),
      expectThat((ctx) => expect(ctx.messages.at(-1)?.asks).toEqual(["output_example"])),
      user("I have none. Please proceed."),
      model({ assistant_message: "I noted that there is no finished example document.", asks: [ask("guardrails")] }, "noted none"),
      expectThat((ctx) => {
        expect(decided(ctx, "output_example")).toEqual(["declined"]);
        expect(item(ctx, "output_example").status).toBe("declined");
      }),
      user("Use the standard rules."),
      model({ assistant_message: `The draft is ready for review. ${questionOf("output_example")}`, guardrails: "Never invent a value; leave a visible placeholder.", asks: [ask("output_example")] }, "re-ask output example"),
      expectThat((ctx) => {
        expect(ctx.reasons).toContain("reask_satisfied");
        expect(ctx.reasons).toContain("fallback_turn");
        expect(ctx.lastReply.toLowerCase()).not.toContain(question("output_example"));
        expect(ctx.messages.at(-1)?.asks).not.toContain("output_example");
        expect(ctx.asked.output_example?.count).toBe(1);
        expect(decided(ctx, "output_example")).toEqual(["declined"]);
        // The service's own reply asks the next open item instead: the mapping, which the section with no heading in the
        // template leaves for the colleague. It is the second time it is asked (the first reply asked it too), as in the
        // session, and it is a question of the intake, not a confirmation a yes would answer.
        expect(item(ctx, "outline").status).toBe("proposed");
        expect(ctx.messages.at(-1)?.asks).toEqual(["outline"]);
        expect(ctx.asked.outline?.count).toBe(2);
        expect(ctx.messages.at(-1)?.confirms ?? []).toEqual([]);
      }),
      user("Confirmed please proceed"),
      model({ assistant_message: "Thanks." }, "mapping confirmed"),
      expectThat((ctx) => {
        expect(decided(ctx, "outline")).toEqual(["confirmed"]);
        expect(item(ctx, "outline").status).toBe("satisfied");
        // Every section keeps its place, as the checklist's Accept stores it: Device Handling outside the template.
        expect(ctx.skill.sections.map((section) => (section.metadata?.template_anchor as { index: number | null } | undefined)?.index)).toEqual([0, 1, 3, null]);
      }),
      user("Is anything else open?"),
      model({ assistant_message: MAPPING, asks: [ask("outline", MAPPING)] }, "re-ask mapping"),
      expectThat((ctx) => {
        expect(ctx.reasons.filter((code) => code === "reask_satisfied")).toHaveLength(2);
        expect(ctx.lastReply).not.toContain("Do the sections map to the template");
        expect(ctx.messages.at(-1)?.asks).not.toContain("outline");
        expect(decided(ctx, "outline")).toEqual(["confirmed"]);
        // The service's own reply asks the next open item: what this skill should not do.
        expect(ctx.messages.at(-1)?.asks).toEqual(["does_not_do"]);
      }),
      user("It should not be used for clinical study reports or label summaries."),
      model({ assistant_message: "I recorded the restrictions.", do_not_use: "Not for clinical study reports or label summaries." }, "does not do recorded"),
      expectThat((ctx) => {
        expect(ctx.skill.do_not_use).toBe("Not for clinical study reports or label summaries.");
        expect(item(ctx, "does_not_do")).toMatchObject({ status: "satisfied", evidence_ref: "field:do_not_use" });
        // Asked by the two replies before the answer, and not again after it.
        expect(ctx.asked.does_not_do?.count).toBe(2);
        expect(ctx.messages.at(-1)?.asks).not.toContain("does_not_do");
        expect(ctx.lastReply.toLowerCase()).not.toContain(question("does_not_do"));
      }),
    ]);
  });
});
