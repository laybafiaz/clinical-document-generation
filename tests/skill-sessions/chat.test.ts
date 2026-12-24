import { describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps } from "@/server/deps";
import { GenAIError, MemoryGenAI } from "@/server/genai/vertex";
import { CONDUCT_LAYERS } from "@/server/conduct/layers.generated";
import { promptVersionFor } from "@/server/conduct/compose";
import {
  INSTRUCTION,
  TURN_FORMAT,
  RECENT_MESSAGE_LIMIT,
  TURN_JSON_SCHEMA,
  applyTurn,
  buildInstruction,
  buildTurnContext,
  recentMessages,
  refreshConversationSummary,
  runTurn,
  runUserTurn,
  structuredSkillState,
  upstreamErrorClass,
  type SkillBuilderTurn,
} from "@/server/skill-sessions/chat";
import { intakeOf } from "@/server/skills/intake";
import { documentFilePath } from "@/server/skills/workspace";
import { composeMarkdown } from "@/server/skills/workspace";
import { testConfig } from "../support/env";
import { SkillRecord, type SkillMessage } from "@/shared/api/skills";

function skill(overrides: Record<string, unknown> = {}) {
  return SkillRecord.parse({ id: "s1", name: "Untitled skill", ...overrides });
}

function blankTurn(overrides: Partial<SkillBuilderTurn> = {}): SkillBuilderTurn {
  return {
    assistant_message: "",
    skill_markdown: "",
    name: "",
    department: "",
    description: "",
    instructions: "",
    skill_type: "",
    sections: [],
    verbatim_text: "",
    guardrails: "",
    criteria: "",
    do_not_use: "",
    missing_fields: [],
    ...overrides,
  };
}

// The one message every model-path failure shows (a 504 keeps its own).
const UNAVAILABLE = { status: 502, code: "assistant_unavailable", message: "The assistant is unavailable right now." };

function msg(role: string, text: string): SkillMessage {
  return { role, text, created_at: "" };
}

describe("structuredSkillState", () => {
  it("is the authoritative business state, not a transcript", () => {
    const record = skill({ name: "My Skill", description: "d", instructions: "i", sections: [{ name: "A", content: "c" }] });
    const state = structuredSkillState(record);
    expect(state).toMatchObject({
      name: "My Skill",
      description: "d",
      instructions: "i",
      skill_type: "orchestration",
      sections: [{ name: "A", content: "c" }],
      verbatim_text: "",
      document_type: "",
      do_not_use: "",
      guardrails: "",
      criteria: "",
      missing_fields: [],
      files: [],
    });
    expect(state.intake).toEqual(expect.arrayContaining([{ id: "test_inputs", status: "unsatisfied", value_summary: "" }]));
    expect(state).not.toHaveProperty("intake_missing");
    expect(state).not.toHaveProperty("next_intake_question");
  });
});

describe("buildInstruction", () => {
  it("composes governance, the Builder's conduct, the output format, the skill's rules and the turn, in that order", () => {
    const record = skill({ guardrails: "Never invent a dose.", instructions: "Use only the protocol." });
    const turn = buildTurnContext(record, [], "TURN_MARKER add a safety section", "(none)");
    const prompt = buildInstruction(record, turn);
    const order = [
      "# Layer 0: Governance",
      CONDUCT_LAYERS.governance.text.trim().split("\n")[0],
      "# Layer 1: Role conduct",
      CONDUCT_LAYERS.builder.text.trim().split("\n")[0],
      "# Output format",
      TURN_FORMAT.split("\n")[0],
      "# Layer 2: Skill rules",
      "Never invent a dose.",
      "# Layer 3: This turn",
      "TURN_MARKER add a safety section",
    ];
    let position = -1;
    for (const part of order) {
      const index = prompt.indexOf(part, position + 1);
      expect(index, part).toBeGreaterThan(position);
      position = index;
    }
    // The format stands outside the fences; the skill rules and the turn are fenced data.
    expect(prompt.indexOf("<<<skill-rules")).toBeGreaterThan(prompt.indexOf("# Output format"));
    expect(prompt.indexOf("<<<turn")).toBeGreaterThan(prompt.indexOf("Use only the protocol."));
  });

  it("carries the intake block in the turn, with what must not be asked again, and no appended question line", () => {
    const record = skill({ document_type: "Protocol", name: "Protocol skill" });
    const prompt = buildInstruction(record, buildTurnContext(record, [], "hello", "(none)"));
    const turn = prompt.slice(prompt.indexOf("# Layer 3: This turn"));
    expect(turn).toContain("Intake state (authoritative, derived from the skill and the colleague's decisions):");
    expect(turn).toContain("Do not ask about these:\n- document_type (what the skill writes): satisfied; Protocol");
    expect(prompt).not.toContain("Next required question");
  });
});

describe("TURN_FORMAT", () => {
  it("describes the do_not_use field and tells the model to leave the rules alone unless asked", () => {
    expect(INSTRUCTION).toBe(TURN_FORMAT);
    expect(TURN_FORMAT).toContain("- do_not_use:");
    expect(TURN_FORMAT).toContain("a message about one section is not that");
  });

  it("describes every structured field and leaves conduct to the Builder's layer", () => {
    for (const field of ["intake_delta", "asks", "suggestions", "pending_confirmations", "input_declarations", "structuring_questions"]) {
      expect(TURN_FORMAT).toContain(`- ${field}:`);
    }
    for (const conduct of ["Do not say that you are a model", "Do not ask for department", "You are the Skill Builder"]) {
      expect(TURN_FORMAT).not.toContain(conduct);
    }
  });
});

describe("buildTurnContext", () => {
  it("assembles the seven blocks in order, at most 6 recent messages, dropping a trailing duplicate", () => {
    const record = skill();
    const messages: SkillMessage[] = [];
    for (let i = 0; i < 7; i += 1) messages.push(msg(i % 2 === 0 ? "user" : "assistant", `m${i}`));
    messages.push(msg("user", "latest")); // trailing duplicate of the submitted text, dropped
    const context = buildTurnContext(record, messages, "latest", "(none)");

    const headings = [
      "Structured skill state (authoritative):",
      "Intake state (authoritative, derived from the skill and the colleague's decisions):",
      "Conversation summary (context aid, not a source of new requirements):",
      "Current skill.md:",
      "Recent messages:",
      "Attached source excerpts (you have read this text):",
      "Current user message:",
      "Update the skill from the current message, the excerpts, and the authoritative state.",
    ];
    let cursor = -1;
    for (const heading of headings) {
      const index = context.indexOf(heading);
      expect(index).toBeGreaterThan(cursor);
      cursor = index;
    }

    const recentBlock = context.slice(context.indexOf("Recent messages:"), context.indexOf("Attached source excerpts"));
    const recentLines = recentBlock.split("\n").filter((line) => line.startsWith("- "));
    expect(recentLines).toHaveLength(RECENT_MESSAGE_LIMIT);
    expect(recentLines[0]).toBe("- assistant: m1");
    expect(recentLines[RECENT_MESSAGE_LIMIT - 1]).toBe("- user: m6");
    expect(context).toContain("Current user message:\nlatest");
  });

  it("names the next question in the intake block instead of appending a required question", () => {
    const record = skill({ name: "" });
    const context = buildTurnContext(record, [], "hello", "(none)");
    expect(context).toContain("Next question, if you ask one:\n- document_type (what the skill writes):");
    expect(context).not.toContain("Next required question");
  });

  it("lists the proposals the colleague just accepted", () => {
    const context = buildTurnContext(skill(), [], "yes", "(none)", { accepted: ["use the template's 4 sections as the outline"] });
    expect(context).toContain("The colleague just accepted these proposals");
    expect(context).toContain("- use the template's 4 sections as the outline");
  });
});

describe("recentMessages", () => {
  it("drops the trailing duplicate of the submitted text and keeps at most RECENT_MESSAGE_LIMIT", () => {
    const record = skill();
    const messages: SkillMessage[] = [];
    for (let i = 0; i < 7; i += 1) messages.push(msg("user", `m${i}`));
    messages.push(msg("user", "same"));
    const kept = recentMessages(record, messages, "same");
    expect(kept).toHaveLength(RECENT_MESSAGE_LIMIT);
    expect(kept[0].text).toBe("m1");
    expect(kept[RECENT_MESSAGE_LIMIT - 1].text).toBe("m6");
  });

  it("keeps the trailing entry when it does not match the submitted text", () => {
    const record = skill();
    const messages = [msg("user", "a"), msg("assistant", "b")];
    expect(recentMessages(record, messages, "different")).toEqual(messages);
  });
});

describe("refreshConversationSummary", () => {
  it("falls back to 'New skill session' for a blank skill with no messages", () => {
    const record = skill();
    expect(refreshConversationSummary(record, [])).toBe("New skill session");
    expect(record.conversation_summary).toBe("New skill session");
  });

  it("joins Name/Purpose/Rules/Sections/Missing and the last two exchanges, clipping long text", () => {
    const record = skill({
      name: "Deviation Report",
      description: "d".repeat(10),
      instructions: "r".repeat(300),
      sections: [{ name: "Background", content: "" }, { name: "Actions", content: "" }],
      missing_fields: ["instructions"],
    });
    const messages = [msg("user", "u".repeat(200)), msg("assistant", "a reply")];
    const summary = refreshConversationSummary(record, messages);
    expect(summary).toBe(
      [
        "Name: Deviation Report",
        `Purpose: ${"d".repeat(10)}`,
        `Rules: ${"r".repeat(217)}...`,
        "Sections: Background, Actions",
        "Missing: instructions",
        `User: ${"u".repeat(137)}...`,
        "Assistant: a reply",
      ].join(" | "),
    );
  });
});

describe("applyTurn", () => {
  const noConflict = () => undefined;

  it("never blanks a field the turn left empty, and copies forward a fresh guardrail/criteria/do_not_use", () => {
    const record = skill({ description: "Existing purpose", instructions: "Existing rules" });
    applyTurn(
      record,
      blankTurn({ assistant_message: "ok", guardrails: "Never invent a number.", criteria: "Pass if sourced.", do_not_use: "Not a policy." }),
      "gemini-2.5-flash",
      noConflict,
    );
    expect(record.description).toBe("Existing purpose");
    expect(record.instructions).toBe("Existing rules");
    expect(record.guardrails).toBe("Never invent a number.");
    expect(record.criteria).toBe("Pass if sourced.");
    expect(record.do_not_use).toBe("Not a policy.");
    expect(record.model).toBe("gemini-2.5-flash");
  });

  it("sets the document type the turn proposes, trimmed and bounded, when the skill has none", () => {
    const record = skill();
    applyTurn(record, blankTurn({ document_type: "  Nonclinical   Overview " }), "m", noConflict);
    expect(record.document_type).toBe("Nonclinical Overview");
    const other = skill();
    applyTurn(other, blankTurn({ document_type: "x".repeat(200) }), "m", noConflict);
    expect(other.document_type).toBe("x".repeat(64));
    const none = skill();
    applyTurn(none, blankTurn({ document_type: "   " }), "m", noConflict);
    applyTurn(none, blankTurn(), "m", noConflict);
    expect(none.document_type).toBe("");
  });

  it("keeps a document type the skill already has unless the user's turn explicitly changes it", () => {
    const record = skill({ document_type: "QCS EZ" });
    for (const text of ["add a toxicology section", "What is the document type?", "add a section for this document type", "make a table for this doc type"]) {
      applyTurn(record, blankTurn({ document_type: "Nonclinical Overview" }), "m", noConflict, "merge", text);
      expect(record.document_type, text).toBe("QCS EZ");
    }
    applyTurn(record, blankTurn({ document_type: "QOS" }), "m", noConflict, "merge", "The document type should be QOS");
    expect(record.document_type).toBe("QOS");
    applyTurn(record, blankTurn({ document_type: "Nonclinical Overview" }), "m", noConflict, "merge", "Change the document type to Nonclinical Overview");
    expect(record.document_type).toBe("Nonclinical Overview");
  });

  it("never changes the skill's type from a turn: it comes only from the Orchestrator | Sub skill switch", () => {
    const record = skill();
    applyTurn(record, blankTurn({ skill_type: "sub" }), "m", noConflict);
    expect(record.skill_type).toBe("orchestration");
    expect(record.kind).not.toBe("Section");
  });

  it("sets the roles the turn read from the colleague's words on the files it names, and marks them chosen", () => {
    const record = skill({
      files: [
        { id: "f1", name: "SRD_1 Bowel urgency.docx", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" },
        { id: "f2", name: "uspi.pdf", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" },
      ],
    });
    applyTurn(record, blankTurn({ file_roles: [{ file: "srd_1 bowel urgency", role: "output" }, { file: "USPI.pdf", role: "input" }, { file: "missing.pdf", role: "input" }] }), "m", noConflict);
    expect(record.files.map((file) => [file.kind, (file as { kind_chosen?: boolean }).kind_chosen])).toEqual([["training", true], ["reference", true]]);
  });

  it("replaces the sections of an offline draft, dropping empty ones, and keeps the metadata of one it names again", () => {
    const meta = { kind: "input", input_key: "phase" };
    const record = skill({ sections: [{ name: "Old", content: "old" }, { name: "Phase", content: "p", metadata: meta }] });
    applyTurn(record, blankTurn({ sections: [{ name: "New", content: "x" }, { name: "", content: "" }, { name: "Phase", content: "p2" }] }), "m", noConflict, "replace");
    expect(record.sections).toEqual([
      { name: "New", content: "x" },
      { name: "Phase", content: "p2", metadata: meta },
    ]);
  });

  describe("section merge", () => {
    const phase = { kind: "input", input_key: "study_phase" };
    const when = { applies_when: { field: "study-phase", one_of: ["Phase 3"] } };
    const mapping = { source_mapping: [{ source: "Clinical study report" }] };
    const saved = () =>
      skill({
        sections: [
          { name: "Study phase", content: "Ask.", metadata: phase },
          { name: "Efficacy", content: "Old efficacy.", metadata: { ...when, ...mapping } },
          { name: "Safety", content: "Old safety.", metadata: { human_review_trigger: "Any death" } },
        ],
      });

    it("keeps every section's metadata when a turn edits one section's content", () => {
      const record = saved();
      applyTurn(record, blankTurn({ sections: [{ name: "Efficacy", content: "New efficacy." }] }), "m", noConflict);
      expect(record.sections).toEqual([
        { name: "Study phase", content: "Ask.", metadata: phase },
        { name: "Efficacy", content: "New efficacy.", metadata: { ...when, ...mapping } },
        { name: "Safety", content: "Old safety.", metadata: { human_review_trigger: "Any death" } },
      ]);
    });

    it("keeps the sections a turn omits, and removes one only when the turn names it in removed", () => {
      const record = saved();
      applyTurn(record, blankTurn({ sections: [{ name: "Safety", content: "Safety v2." }] }), "m", noConflict);
      expect(record.sections.map((item) => item.name)).toEqual(["Study phase", "Efficacy", "Safety"]);
      applyTurn(record, blankTurn({ sections: [], removed: ["efficacy"] }), "m", noConflict);
      expect(record.sections.map((item) => item.name)).toEqual(["Study phase", "Safety"]);
      expect(record.sections[1]).toMatchObject({ content: "Safety v2.", metadata: { human_review_trigger: "Any death" } });
    });

    it("stores an applies_when the turn sets, keeping the section's other metadata", () => {
      const record = saved();
      const problems = applyTurn(
        record,
        blankTurn({ sections: [{ name: "Safety", content: "Old safety.", metadata: { ...when, human_review_trigger: "Any death" } }] }),
        "m",
        noConflict,
      );
      expect(problems).toEqual([]);
      expect(record.sections[2].metadata).toEqual({ ...when, human_review_trigger: "Any death" });
      expect(record.sections[0].metadata).toEqual(phase);
    });

    it("stores metadata on a section the turn adds", () => {
      const record = saved();
      const problems = applyTurn(record, blankTurn({ sections: [{ name: "Dose", content: "d", metadata: { kind: "fixed", fixed_value: "Fixed text" } }] }), "m", noConflict);
      expect(problems).toEqual([]);
      expect(record.sections.at(-1)).toEqual({ name: "Dose", content: "d", metadata: { kind: "fixed", fixed_value: "Fixed text" } });
    });

    it("reports an invalid declaration and does not store it", () => {
      const record = saved();
      const bad = { applies_when: { field: "no-such-section", one_of: ["x"] } };
      const problems = applyTurn(record, blankTurn({ sections: [{ name: "Safety", content: "Safety v2.", metadata: bad }] }), "m", noConflict);
      expect(problems).toEqual(["Safety: applies_when.field names a section the skill does not have"]);
      expect(record.sections[2]).toEqual({ name: "Safety", content: "Safety v2.", metadata: { human_review_trigger: "Any death" } });
      const added = applyTurn(record, blankTurn({ sections: [{ name: "Dose", content: "d", metadata: { kind: "input" } }] }), "m", noConflict);
      expect(added).toEqual(['Dose: kind "input" needs input_key']);
      expect(record.sections.at(-1)).toEqual({ name: "Dose", content: "d" });
    });

    it("keeps the order: listed sections in the turn's order, kept ones in place, new ones after the one before them", () => {
      const record = saved();
      applyTurn(
        record,
        blankTurn({ sections: [{ name: "Safety", content: "s" }, { name: "Dose", content: "d" }, { name: "Study phase", content: "p" }, { name: "Intro", content: "i" }] }),
        "m",
        noConflict,
      );
      // Safety and Study phase swap places; Efficacy stays between them; Dose follows Safety, Intro follows Study phase.
      expect(record.sections.map((item) => item.name)).toEqual(["Safety", "Dose", "Efficacy", "Study phase", "Intro"]);
      expect(record.sections[3].metadata).toEqual(phase);
      const lead = saved();
      applyTurn(lead, blankTurn({ sections: [{ name: "Intro", content: "i" }, { name: "Efficacy", content: "e" }] }), "m", noConflict);
      expect(lead.sections.map((item) => item.name)).toEqual(["Study phase", "Intro", "Efficacy", "Safety"]);
    });
  });

  describe("turn drift", () => {
    const rules = "Use only the named sources. Omit any fact that is not in them.";
    const phase = { kind: "input", input_key: "study_phase" };
    const mapping = { source_mapping: [{ source: "Clinical study report" }] };
    const saved = () =>
      skill({
        instructions: rules,
        guardrails: "Never invent a number.",
        do_not_use: "Not a policy.",
        sections: [
          { name: "1. Study phase", content: "Ask.", metadata: phase },
          { name: "2. Efficacy", content: "Old efficacy.", metadata: mapping },
          { name: "3. Safety", content: "Old safety." },
        ],
      });
    const drift = { instructions: "Rewritten rules.", guardrails: "Never delete a section.", do_not_use: "Not a protocol." };

    it("keeps the rules when the message is about a section, and logs only a reason code", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const record = saved();
      applyTurn(record, blankTurn({ ...drift, sections: [{ name: "2. Efficacy", content: "New efficacy." }] }), "m", noConflict, "merge", "Make the Efficacy section shorter");
      expect(record.instructions).toBe(rules);
      expect(record.guardrails).toBe("Never invent a number.");
      expect(record.do_not_use).toBe("Not a policy.");
      expect(record.sections[1].content).toBe("New efficacy.");
      const logged = warn.mock.calls.map((call) => String(call[0])).join("");
      expect(logged).toContain("instructions_kept");
      expect(logged).not.toContain("Rewritten");
      warn.mockRestore();
    });

    it("keeps a saved do_not_use when the message is only a none answer or an ordinary section request", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      for (const text of ["none", "This section is not about dosing, none of it", "Add a note that this is not a table"]) {
        const record = saved();
        applyTurn(record, blankTurn({ do_not_use: "Not a protocol." }), "m", noConflict, "merge", text);
        expect(record.do_not_use, text).toBe("Not a policy.");
      }
      expect(warn.mock.calls.map((call) => String(call[0])).join("")).toContain("do_not_use_kept");
      warn.mockRestore();
    });

    it("changes the rules when the message is about them, or when the skill has none yet", () => {
      const record = saved();
      applyTurn(record, blankTurn({ instructions: "Rewritten rules." }), "m", noConflict, "merge", "Change the instructions so promotional material is not a source");
      expect(record.instructions).toBe("Rewritten rules.");
      applyTurn(record, blankTurn({ guardrails: "Never delete a section." }), "m", noConflict, "merge", "It must never delete a section");
      expect(record.guardrails).toBe("Never invent a number. Never delete a section.");
      applyTurn(record, blankTurn({ do_not_use: "Not a protocol." }), "m", noConflict, "merge", "It should not be a protocol");
      expect(record.do_not_use).toBe("Not a protocol.");
      const fresh = skill();
      applyTurn(fresh, blankTurn(drift), "m", noConflict, "merge", "Add a safety section");
      expect(fresh).toMatchObject({ instructions: "Rewritten rules.", guardrails: "Never delete a section.", do_not_use: "Not a protocol." });
    });

    it("keeps the text of sections the message is not about, and rewrites the ones it names or all of them", () => {
      const all = [{ name: "1. Study phase", content: "Phase rewritten." }, { name: "2. Efficacy", content: "Efficacy rewritten." }, { name: "3. Safety", content: "Safety rewritten." }];
      const record = saved();
      applyTurn(record, blankTurn({ sections: all }), "m", noConflict, "merge", "Make the Safety section stricter");
      expect(record.sections.map((item) => item.content)).toEqual(["Ask.", "Old efficacy.", "Safety rewritten."]);
      const byNumber = saved();
      applyTurn(byNumber, blankTurn({ sections: all }), "m", noConflict, "merge", "Shorten section 2");
      expect(byNumber.sections.map((item) => item.content)).toEqual(["Ask.", "Efficacy rewritten.", "Old safety."]);
      const whole = saved();
      applyTurn(whole, blankTurn({ sections: all }), "m", noConflict, "merge", "Rewrite all sections in plain language");
      expect(whole.sections.map((item) => item.content)).toEqual(["Phase rewritten.", "Efficacy rewritten.", "Safety rewritten."]);
    });

    it("keeps a section's metadata when its heading is renumbered or renamed in number only", () => {
      const record = saved();
      applyTurn(record, blankTurn({ sections: [{ name: "4. Efficacy", content: "Old efficacy." }] }), "m", noConflict, "merge", "Renumber the headings");
      expect(record.sections.map((item) => item.name)).toEqual(["1. Study phase", "4. Efficacy", "3. Safety"]);
      expect(record.sections[1].metadata).toEqual(mapping);
      const aligned = saved();
      applyTurn(aligned, blankTurn({ sections: [{ name: "2.1 Efficacy", content: "From the template." }, { name: "Dose", content: "d" }] }), "m", noConflict, "replace");
      expect(aligned.sections.map((item) => item.name)).toEqual(["2.1 Efficacy", "Dose"]);
      expect(aligned.sections[0].metadata).toEqual(mapping);
    });
  });

  it("merges guardrails instead of overwriting them", () => {
    const record = skill({ guardrails: "Never invent a number." });
    applyTurn(record, blankTurn({ guardrails: "Never invent a number. Never delete a section." }), "m", noConflict);
    expect(record.guardrails).toBe("Never invent a number. Never delete a section.");
  });

  it("sets name_conflict/duplicate_of and keeps the old name when the proposed name is taken", () => {
    const record = skill({ name: "Original" });
    const other = skill({ id: "s2", name: "Taken Name" });
    applyTurn(record, blankTurn({ name: "Taken Name" }), "m", (name) => (name === "Taken Name" ? other : undefined));
    expect(record.name).toBe("Original");
    expect(record.name_conflict).toBe("Taken Name");
    expect(record.duplicate_of).toBe("Taken Name");
  });

  it("discards the model's markdown when verbatim_text is missing from it", () => {
    const record = skill({ name: "My Skill", description: "d", instructions: "i", verbatim_text: "Must say X" });
    applyTurn(
      record,
      blankTurn({ sections: [{ name: "A", content: "a" }, { name: "B", content: "b" }], skill_markdown: "---\ntitle: x\n---\n## A\ntext without the phrase" }),
      "m",
      noConflict,
    );
    expect(record.skill_markdown).toBe(composeMarkdown(record));
  });

  it("discards the model's markdown when it has fewer than 2 '## ' headings while sections exist", () => {
    const record = skill({ name: "My Skill", description: "d", instructions: "i" });
    applyTurn(
      record,
      blankTurn({ sections: [{ name: "A", content: "a" }, { name: "B", content: "b" }], skill_markdown: "---\ntitle: x\n---\n## Only one heading\ntext" }),
      "m",
      noConflict,
    );
    expect(record.skill_markdown).toBe(composeMarkdown(record));
  });

  it("ignores the model's missing_fields and recomputes them from the saved skill state", () => {
    const record = skill();
    applyTurn(record, blankTurn({ assistant_message: "What should this skill produce?", missing_fields: ["department", "owner"] }), "gemini-2.5-flash", noConflict);
    expect(record.missing_fields).toEqual(["name", "description", "instructions"]);
    expect(record.missing_fields).not.toContain("department");
    refreshConversationSummary(record, []);
    expect(record.conversation_summary).toContain("Missing: name");
  });

  it("keeps the model's markdown under re-stamped server front matter, with no ## Documents list of the creator's files", () => {
    const record = skill({
      name: "My Skill",
      status: "draft",
      files: [{ id: "f1", name: "input.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }],
    });
    const modelMd = "---\ntitle: Ignored\n---\n## 1. A {#a}\n**Expectation:** x\n\n## 2. B {#b}\n**Expectation:** y\n";
    applyTurn(record, blankTurn({ sections: [{ name: "A", content: "a" }], skill_markdown: modelMd }), "m", noConflict);
    expect(record.skill_markdown.startsWith("---\nid: s1\ntitle: My Skill\ntype: orchestration\nstatus: draft\n---\n")).toBe(true);
    expect(record.skill_markdown).toContain("## 1. A {#a}");
    expect(record.skill_markdown).not.toContain("## Documents");
    expect(record.skill_markdown).not.toContain("input.md");
  });

  it("writes a section handed to a sub skill as its heading and the link only", () => {
    const record = skill({ sections: [{ name: "A", content: "**Expectation:** a" }, { name: "B", content: "", metadata: { sub_skill: "b-sub" } }] });
    applyTurn(record, blankTurn({ sections: [{ name: "B", content: "**Expectation:** rewritten" }] }), "m", noConflict);
    expect(record.sections[1]).toEqual({ name: "B", content: "", metadata: { sub_skill: "b-sub" } });
    expect(record.skill_markdown).toContain("## 2. B {#b}\n\nWritten by the sub skill `b-sub`");
  });
});

function findKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => findKey(item, key));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([k, v]) => k === key || findKey(v, key));
  }
  return false;
}

describe("TURN_JSON_SCHEMA", () => {
  it("never carries a 'default' keyword (Vertex's responseJsonSchema does not document it), but keeps an object schema with properties and the same required list", () => {
    expect(findKey(TURN_JSON_SCHEMA, "default")).toBe(false);
    expect(TURN_JSON_SCHEMA.type).toBe("object");
    expect(Object.keys(TURN_JSON_SCHEMA.properties as object).length).toBeGreaterThan(0);
    // zod still lists a .default()-carrying field as required (the default
    // fills it only on .parse(), not in the JSON Schema); stripping "default"
    // keys must not touch "required" - it stays every property, unchanged.
    expect(TURN_JSON_SCHEMA.required).toEqual(Object.keys(TURN_JSON_SCHEMA.properties as object));
    expect(TURN_JSON_SCHEMA.required).toContain("assistant_message");
  });
});

describe("runTurn", () => {
  it("parses a scripted structured JSON reply into a turn, requesting the turn schema", async () => {
    const genai = new MemoryGenAI();
    const objects = new MemoryObjectStore();
    const record = skill();
    genai.script(JSON.stringify({ assistant_message: "Captured the purpose. What should we call this skill?", name: "My Skill" }));
    const turn = await runTurn({ genai, objects }, record, [], "Draft from the file", "gemini-2.5-flash");
    expect(turn.assistant_message).toBe("Captured the purpose. What should we call this skill?");
    expect(turn.name).toBe("My Skill");
    expect(genai.requests[0]).toMatchObject({ model: "gemini-2.5-flash", temperature: 0.2, maxOutputTokens: 16384, timeoutMs: 120_000 });
    expect(genai.requests[0].responseJsonSchema).toBe(TURN_JSON_SCHEMA);
  });

  it("reads the proposed document_type from the reply, and the schema and prompt offer the field", async () => {
    const genai = new MemoryGenAI();
    genai.script(JSON.stringify({ assistant_message: "I took this to be a Nonclinical Overview.", document_type: "Nonclinical Overview" }));
    const turn = await runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "Make the NCO skill", "gemini-2.5-flash");
    expect(turn.document_type).toBe("Nonclinical Overview");
    expect(Object.keys((TURN_JSON_SCHEMA as { properties: Record<string, unknown> }).properties)).toContain("document_type");
    expect(INSTRUCTION).toContain("document_type");
  });

  it("maps a blank reply to the fixed unavailable message", async () => {
    const genai = new MemoryGenAI();
    genai.script("");
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
  });

  it("maps an empty assistant_message after a valid parse to the same fixed message", async () => {
    const genai = new MemoryGenAI();
    genai.script(JSON.stringify({ assistant_message: "   " }));
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
  });

  it("never shows the model's reply when it is not valid JSON", async () => {
    const genai = new MemoryGenAI();
    genai.script("NOT_JSON_MARKER here is my answer in prose");
    const error = await runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash").catch((caught: unknown) => caught);
    expect(error).toMatchObject(UNAVAILABLE);
    expect(JSON.stringify(error) + String((error as Error).message)).not.toContain("NOT_JSON_MARKER");
  });

  it("never shows the model's reply when it does not match the turn schema", async () => {
    const genai = new MemoryGenAI();
    genai.script(JSON.stringify({ assistant_message: 42, name: "SCHEMA_MARKER" }));
    const error = await runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash").catch((caught: unknown) => caught);
    expect(error).toMatchObject(UNAVAILABLE);
    expect(String((error as Error).message)).not.toContain("SCHEMA_MARKER");
  });

  it("shows the fixed message for a plain Error from the model client, whatever it says", async () => {
    const genai = new MemoryGenAI();
    genai.script(new Error("PLAIN_ERROR_MARKER quota exceeded for project my-project"));
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
  });

  it("hides a credential-shaped error behind the generic unavailable message", async () => {
    const genai = new MemoryGenAI();
    genai.script(new Error("reauthenticate with gcloud"));
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
  });

  it("shows the fixed message when reading an attached document fails before the call, and never calls the model", async () => {
    const genai = new MemoryGenAI();
    const objects = new MemoryObjectStore();
    vi.spyOn(objects, "readBytes").mockRejectedValue(new Error("STORAGE_MARKER gs://my-bucket/skills/s1/documents/notes.md: 403"));
    const record = skill({ files: [{ id: "f1", name: "notes.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runTurn({ genai, objects }, record, [], "hi", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
    expect(genai.requests).toHaveLength(0);
    errorSpy.mockRestore();
  });

  it("rejects a bad model id with 400 before ever calling the model", async () => {
    const genai = new MemoryGenAI();
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "not a model!")).rejects.toMatchObject({
      status: 400,
      message: "That model id is not valid.",
    });
    expect(genai.requests).toHaveLength(0);
  });

  it("hides a Vertex 5xx error's project id and permission detail behind the fixed unavailable message, and logs only its class", async () => {
    const genai = new MemoryGenAI();
    const secret = "Permission 'aiplatform.endpoints.predict' denied on resource '//aiplatform.googleapis.com/projects/my-project/locations/global/publishers/google/models/gemini-3.8-flash'";
    const userText = "USER_TEXT_MARKER draft my dose table skill";
    genai.script(new GenAIError(502, secret));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], userText, "gemini-2.5-flash")).rejects.toMatchObject({
      status: 502,
      message: "The assistant is unavailable right now.",
    });
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    expect(logged).toHaveLength(1);
    const line = JSON.parse(logged[0]);
    expect(line).toMatchObject({ skillId: "s1", model: "gemini-2.5-flash", reason: "model_error", status: 502, error_class: "GenAIError" });
    expect(line).not.toHaveProperty("error");
    // The upstream message never reaches the log: it names the project and the permission.
    expect(logged[0]).not.toContain("my-project");
    expect(logged[0]).not.toContain("aiplatform");
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
    expect(logged[0]).not.toContain("The assistant is unavailable right now.");
  });

  // An error from outside the model client (here a reply the turn cannot even read) escapes runTurn unlogged, so
  // runUserTurn logs it before the offline draft: as its class only, never its message.
  it("logs a failure runTurn did not classify by its class only, never its message", async () => {
    const { deps } = makeTestDeps();
    const upstream = "UPSTREAM_MARKER projects/my-project/locations/global: quota exceeded for user@example.com";
    const unreadable = { trim: () => { throw new TypeError(upstream); } } as unknown as string;
    deps.genai = { generate: async () => unreadable };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runUserTurn(deps, skill(), "USER_TEXT_MARKER draft it", "gemini-2.5-flash", { retry: false, now: deps.now() })).rejects.toMatchObject({ status: 502 });
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    const failures = logged.map((entry) => JSON.parse(entry)).filter((line) => line.reason === "model_error");
    expect(failures).toEqual([{ at: "skill-sessions/chat.runUserTurn", skillId: "s1", model: "gemini-2.5-flash", reason: "model_error", status: 502, error_class: "TypeError" }]);
    expect(logged.join(" ")).not.toContain("UPSTREAM_MARKER");
    expect(logged.join(" ")).not.toContain("USER_TEXT_MARKER");
  });

  it("names an upstream error by a fixed class, never by text", () => {
    expect(upstreamErrorClass(new GenAIError(502, "denied on projects/my-project"))).toBe("GenAIError");
    expect(upstreamErrorClass(new TypeError("fetch failed: my-project"))).toBe("TypeError");
    const named = new Error("x");
    named.name = "Error: quota exceeded for projects/my-project";
    expect(upstreamErrorClass(named)).toBe("unknown");
    expect(upstreamErrorClass("a bare upstream string")).toBe("unknown");
    expect(upstreamErrorClass(undefined)).toBe("unknown");
  });

  // One structured line per failure, naming the reason; the upstream status
  // and error class only for a model_error. Never the user's text or the reply.
  it.each([
    ["empty_reply", () => ""],
    ["empty_reply", () => JSON.stringify({ assistant_message: "   ", name: "REPLY_MARKER" })],
    ["invalid_json", () => "REPLY_MARKER this is prose, not JSON"],
    ["schema_mismatch", () => JSON.stringify({ assistant_message: 42, name: "REPLY_MARKER" })],
  ])("logs exactly one %s line without the user's text or the model's reply", async (reason, scripted) => {
    const genai = new MemoryGenAI();
    genai.script(scripted());
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "USER_TEXT_MARKER please draft", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    expect(logged).toHaveLength(1);
    const line = JSON.parse(logged[0]);
    expect(line).toMatchObject({ at: expect.stringContaining("skill-sessions/chat"), skillId: "s1", model: "gemini-2.5-flash", reason });
    expect(line).not.toHaveProperty("status");
    expect(line).not.toHaveProperty("error");
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
    expect(logged[0]).not.toContain("REPLY_MARKER");
  });

  it("logs exactly one storage_read line when an attached document cannot be read, without the user's text", async () => {
    const genai = new MemoryGenAI();
    const objects = new MemoryObjectStore();
    vi.spyOn(objects, "readBytes").mockRejectedValue(new Error("STORAGE_MARKER gs://my-bucket/skills/s1/documents/notes.md: 403"));
    const record = skill({ files: [{ id: "f1", name: "notes.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runTurn({ genai, objects }, record, [], "USER_TEXT_MARKER please draft", "gemini-2.5-flash")).rejects.toMatchObject(UNAVAILABLE);
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({ skillId: "s1", model: "gemini-2.5-flash", reason: "storage_read" });
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
  });

  it("keeps the previous backend's timeout message for a 504", async () => {
    const genai = new MemoryGenAI();
    genai.script(new GenAIError(504, "timeout"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runTurn({ genai, objects: new MemoryObjectStore() }, skill(), [], "hi", "gemini-2.5-flash")).rejects.toMatchObject({
      status: 504,
      message: "The model took too long to respond.",
    });
    errorSpy.mockRestore();
  });
});

function makeTestDeps() {
  const objects = new MemoryObjectStore();
  const genai = new MemoryGenAI();
  const db = new MemoryDatabase();
  const now = () => new Date("2026-10-02T00:00:00.000Z");
  const deps = makeDeps(testConfig(), db, { objects, genai, now });
  return { deps, objects, genai, db, now };
}

describe("runUserTurn", () => {
  it("appends the user message before the model call, and keeps it when the model fails and the offline draft also fails", async () => {
    const { deps, genai, db } = makeTestDeps();
    const record = skill();
    genai.script(new Error("boom"));

    await expect(runUserTurn(deps, record, "please draft a skill", "gemini-2.5-flash", { retry: false, now: deps.now() })).rejects.toMatchObject({
      status: 502,
    });

    const messages = await deps.skills.messages(record.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "user", text: "please draft a skill" });
    expect(db.rows.get("skill_versions")).toHaveLength(1);
  });

  it("does not duplicate the user message on a retry of the same text", async () => {
    const { deps, genai } = makeTestDeps();
    const record = skill();
    // First attempt fails outright (no attachments for an offline draft), so
    // only the user's own line is persisted - no assistant reply yet.
    genai.script(new Error("boom"));
    await expect(runUserTurn(deps, record, "hello there", "gemini-2.5-flash", { retry: false, now: deps.now() })).rejects.toBeTruthy();

    // Retrying the same text should reuse that stored line, not duplicate it.
    genai.script(JSON.stringify({ assistant_message: "Got it, thanks." }));
    const result = await runUserTurn(deps, record, "hello there", "gemini-2.5-flash", { retry: true, now: deps.now() });
    expect(result.live).toBe(true);

    const messages = await deps.skills.messages(record.id);
    expect(messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(1);
  });

  it("keeps section metadata across a live turn and tells the colleague what it did not save, not a 500", async () => {
    const { deps, genai } = makeTestDeps();
    const phase = { kind: "input", input_key: "study_phase" };
    const record = skill({
      sections: [
        { name: "Study phase", content: "Ask.", metadata: phase },
        { name: "Safety", content: "Old safety." },
      ],
    });
    genai.script(
      JSON.stringify({
        assistant_message: "Updated.",
        sections: [{ name: "Safety", content: "New safety.", metadata: { applies_when: { field: "nowhere", one_of: ["x"] } } }],
      }),
    );
    const result = await runUserTurn(deps, record, "tighten the safety section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(result.live).toBe(true);
    expect(result.skill.sections).toEqual([
      { name: "Study phase", content: "Ask.", metadata: phase },
      { name: "Safety", content: "New safety." },
    ]);
    expect(result.assistantMessage).toContain("I did not save these section settings: Safety: applies_when.field names a section the skill does not have.");
  });

  it("falls back to the offline draft and sets live=false when the model fails but a source document is attached", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const record = skill({ files: [{ id: "f1", name: "deviation-log.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    await objects.writeText(documentFilePath(record.id, "deviation-log.md"), "# Deviation Report\n## Background\ntext\n", "text/markdown");
    genai.script(new Error("boom"));

    const result = await runUserTurn(deps, record, "draft from the file", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(result.live).toBe(false);
    expect(result.skill.name).toBe("Deviation Report");
    expect(result.assistantMessage).toContain("I drafted Deviation Report from the attached documents.");
  });

  it("offers the template's outline as a suggestion, keeps the reply, and applies the outline only on the colleague's yes", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const record = skill({
      name: "My Skill",
      description: "Writes a deviation summary for quality reviewers.",
      instructions: "Use only the deviation log.",
      guardrails: "Never guess a date.",
      files: [{ id: "f1", name: "template.md", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }],
    });
    const templateText = ["1.0 Purpose", "text", "2.0 Scope", "text", "3.0 Procedure", "text", "4.0 Records", "text"].join("\n");
    await objects.writeText(documentFilePath(record.id, "template.md"), templateText, "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "Captured what you said." }));

    const first = await runUserTurn(deps, record, "draft from the template", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(first.live).toBe(true);
    expect(first.skill.sections).toEqual([]);
    expect(first.assistantMessage).toBe("Captured what you said.\n\nShall I use the template's 4 sections as the outline? Reply yes to apply it, or no to leave it as it is.");
    const offered = first.messages.at(-1);
    expect(offered?.suggestions).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f]{6}-t1:sg-outline$/), target: "outline", requires_confirmation: true, status: "open", action: "template_outline", outline: ["Purpose", "Scope", "Procedure", "Records"], evidence_ref: "template.md" }),
    ]);
    expect(offered?.suggestions?.[0].reason).toContain("template.md");
    expect(offered?.asks).toEqual(["outline"]);

    genai.script(JSON.stringify({ assistant_message: "I used the template's sections." }));
    const second = await runUserTurn(deps, first.skill, "yes please", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(second.skill.sections.map((s) => s.name)).toEqual(["Purpose", "Scope", "Procedure", "Records"]);
    expect(second.messages.find((m) => m.suggestions?.length)?.suggestions?.[0].status).toBe("accepted");
    expect(String(genai.requests[1].systemInstruction)).toContain("- use the template's 4 sections as the outline");
    expect(second.assistantMessage).toContain("I used the template's sections.");
    // A yes to the outline confirms the sections only: the purpose, rules, guardrails and document type stay, and what
    // the template would also set comes back as its own proposals on this reply.
    expect(second.skill).toMatchObject({
      description: "Writes a deviation summary for quality reviewers.",
      instructions: "Use only the deviation log.",
      guardrails: "Never guess a date.",
      criteria: "",
      document_type: "",
      name: "My Skill",
    });
    const proposals = second.messages.at(-1);
    expect((proposals?.pending_confirmations ?? []).map((item) => item.field)).toEqual(expect.arrayContaining(["description"]));
    expect(proposals?.suggestions).toEqual([expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f]{6}-t2:sg-rules$/), action: "template_rules", status: "open" })]);
    expect(second.assistantMessage).toContain("take the template's source rules, guardrails");

    genai.script(JSON.stringify({ assistant_message: "Applied." }));
    const rules = proposals?.suggestions?.[0].id ?? "";
    const third = await runUserTurn(deps, second.skill, "", "gemini-2.5-flash", { retry: false, now: deps.now(), accept: [rules] });
    expect(third.skill.instructions).toContain("The approved output template is template.md.");
    expect(third.skill.guardrails.startsWith("Never guess a date.")).toBe(true);
    expect(third.skill.description).toBe("Writes a deviation summary for quality reviewers.");
  });

  it("never offers the template outline again once the colleague says no", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const record = skill({ name: "My Skill", files: [{ id: "f1", name: "template.md", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    await objects.writeText(documentFilePath(record.id, "template.md"), ["1.0 Purpose", "t", "2.0 Scope", "t", "3.0 Procedure", "t"].join("\n"), "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const first = await runUserTurn(deps, record, "draft from the template", "gemini-2.5-flash", { retry: false, now: deps.now() });
    // The turn proposes what the template still allows (rule R4), but never the outline the colleague declined.
    const purpose = { target: "purpose", proposal: "Writes the document template.md lays out.", reason: "The title of template.md.", evidence_ref: "template.md", requires_confirmation: false };
    genai.script(JSON.stringify({ assistant_message: "Kept your outline.", suggestions: [purpose] }));
    const second = await runUserTurn(deps, first.skill, "no", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(second.skill.sections).toEqual([]);
    expect(second.messages.find((m) => m.suggestions?.length)?.suggestions?.[0].status).toBe("declined");
    expect(second.messages.at(-1)?.suggestions?.map((item) => item.target)).toEqual(["purpose"]);
    // No repair call: the declined outline is not a proposal the validator asks for again.
    expect(genai.requests).toHaveLength(2);
  });

  it("logs exactly one line for a failed turn with no documents to draft from (runTurn's reason, no second line from the fallback)", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script("REPLY_MARKER this is prose, not JSON");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runUserTurn(deps, skill(), "USER_TEXT_MARKER please draft", "gemini-2.5-flash", { retry: false, now: deps.now() })).rejects.toMatchObject(UNAVAILABLE);
    const logged = errorSpy.mock.calls.map((args) => String(args[0]));
    errorSpy.mockRestore();
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({ skillId: "s1", model: "gemini-2.5-flash", reason: "invalid_json" });
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
    expect(logged[0]).not.toContain("REPLY_MARKER");
  });

  it("runs a Claude turn through the same structured request, by Vertex's model id", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Drafted with Claude." }));
    const record = skill();
    const result = await runUserTurn(deps, record, "please draft", "claude-opus-5.5", { retry: false, now: deps.now() });
    expect(genai.requests).toHaveLength(1);
    expect(genai.requests[0]).toMatchObject({ model: "claude-opus-5-5", responseJsonSchema: expect.any(Object) });
    expect(result.live).toBe(true);
    expect(result.assistantMessage).toContain("Drafted with Claude.");
  });

  it("persists exactly twice for a normal successful turn", async () => {
    const { deps, genai, db } = makeTestDeps();
    const record = skill({ name: "My Skill", description: "d", instructions: "i" });
    genai.script(JSON.stringify({ assistant_message: "Got it, thanks." }));
    await runUserTurn(deps, record, "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(db.rows.get("skill_versions")).toHaveLength(2);
    expect(record.version).toBe("1");
  });

  it("steps the decimal only when the chat turn changes the skill", async () => {
    const { deps, genai } = makeTestDeps();
    const record = skill({ name: "My Skill", description: "d", instructions: "i", version: "0.2" });
    genai.script(JSON.stringify({ assistant_message: "Purpose updated.", description: "A dose table for authors." }));
    const result = await runUserTurn(deps, record, "use this purpose", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(result.skill.version).toBe("0.3");
    expect(result.skill.description).toBe("A dose table for authors.");
  });

  it("rejects a blank message with no attachments as 422 invalid", async () => {
    const { deps } = makeTestDeps();
    const record = skill();
    await expect(runUserTurn(deps, record, "   ", "gemini-2.5-flash", { retry: false, now: deps.now() })).rejects.toMatchObject({
      status: 422,
      message: "Enter a message or attach a document.",
    });
  });

  it("persists with the calling principal's e-mail as the actor, not always the skill owner", async () => {
    const { deps, genai, db } = makeTestDeps();
    const record = skill({ owner: "owner@example.com" });
    genai.script(JSON.stringify({ assistant_message: "Got it, thanks." }));
    await runUserTurn(deps, record, "hello", "gemini-2.5-flash", { retry: false, now: deps.now(), actorEmail: "acting.user@example.com" });
    const rows = db.rows.get("skill_versions") ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.created_by === "acting.user@example.com")).toBe(true);
  });

  it("refuses a chat turn on an approved skill and leaves that skill approved", async () => {
    const { deps, genai } = makeTestDeps();
    const record = skill({ owner: "owner@example.com", status: "published", version: "1.0", audit_trail: [{ at_iso: "2026-10-01T00:00:00.000Z", who: "Jordan Lee", text: "Published · Untitled skill" }] });
    genai.script(JSON.stringify({ assistant_message: "Updated the draft." }));
    await expect(runUserTurn(deps, record, "change the purpose", "gemini-2.5-flash", {
      retry: false,
      now: deps.now(),
      actorEmail: "maya.patel@example.com",
    })).rejects.toMatchObject({ status: 409, code: "needs_new_version" });
    expect(record.status).toBe("published");
    expect(record.version).toBe("1.0");
    expect(record.audit_trail).toHaveLength(1);
  });
});

describe("the structured turn", () => {
  // A skill whose document type, template, purpose and name are settled, so the next open intake item is the outline.
  const settled = (overrides: Record<string, unknown> = {}) =>
    skill({
      name: "Protocol skill",
      document_type: "Protocol",
      description: "Writes a study protocol for authors.",
      intake_ledger: [{ item: "template", decision: "no_template", by: "owner@example.com", at: "2026-10-01T00:00:00.000Z" }],
      ...overrides,
    });
  const warnings = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[0]));

  it("records the Builder's prompt version on a model reply, and none on an offline draft", async () => {
    const { deps, genai, objects } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const live = await runUserTurn(deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(live.messages.at(-1)).toMatchObject({ role: "assistant", prompt_version: promptVersionFor("builder") });
    expect(live.messages.at(-1)?.prompt_version).toMatch(/^builder\/\d+\+gov\/\d+$/);
    expect(live.messages.at(-2)).not.toHaveProperty("prompt_version");

    const record = skill({ id: "s2", files: [{ id: "f1", name: "deviation-log.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    await objects.writeText(documentFilePath(record.id, "deviation-log.md"), "# Deviation Report\n## Background\ntext\n", "text/markdown");
    genai.script(new Error("boom"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const offline = await runUserTurn(deps, record, "draft from the file", "gemini-2.5-flash", { retry: false, now: deps.now() });
    errorSpy.mockRestore();
    expect(offline.live).toBe(false);
    expect(offline.messages.at(-1)).not.toHaveProperty("prompt_version");
  });

  it("ends the reply with the turn's own valid ask, and records the item it asks about", async () => {
    const { deps, genai } = makeTestDeps();
    const question = "Which sections should the protocol have, in order?";
    genai.script(JSON.stringify({ assistant_message: "I noted the purpose.", asks: [{ item: "outline", question, why_it_matters: "The sections are what the drafter writes." }] }));
    const result = await runUserTurn(deps, settled(), "It is for study teams", "gemini-2.5-flash", { retry: false, now: deps.now() });
    // The file note the reply carried before (sources.ts mentionNotes) stays between the message and the question.
    expect(result.assistantMessage.startsWith("I noted the purpose.\n")).toBe(true);
    expect(result.assistantMessage.endsWith(`\n\n${question}`)).toBe(true);
    expect(result.messages.at(-1)?.asks).toEqual(["outline"]);
  });

  it("refuses an ask on a satisfied item, repairs the turn with one call, asks the next open item, and logs only the reason codes", async () => {
    const { deps, genai } = makeTestDeps();
    const reask = "What document should this skill write, in everyday words?";
    genai.script(JSON.stringify({ assistant_message: `REPLY_MARKER Got it. ${reask}`, asks: [{ item: "document_type", question: reask, why_it_matters: "x" }] }));
    genai.script(JSON.stringify({ assistant_message: "REPAIR_MARKER Got it." }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, settled(), "USER_TEXT_MARKER it writes protocols", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const logged = warnings(warn);
    warn.mockRestore();
    expect(genai.requests).toHaveLength(2);
    // The repair call is the same request with the broken rule named in plain words, at the same temperature.
    expect(String(genai.requests[1].systemInstruction)).toContain("Do not ask about what the skill writes (document_type): it is already settled.");
    expect(String(genai.requests[0].systemInstruction)).not.toContain("broke these rules");
    expect(genai.requests[1].temperature).toBe(genai.requests[0].temperature);
    expect(result.assistantMessage).not.toContain(reask);
    expect(result.assistantMessage).not.toContain("REPLY_MARKER");
    expect(result.assistantMessage.startsWith("REPAIR_MARKER Got it.\n")).toBe(true);
    expect(result.assistantMessage.endsWith("\n\nWhich sections should the document have, in order?")).toBe(true);
    expect(result.messages.at(-1)?.asks).toEqual(["outline"]);
    expect(logged).toHaveLength(1);
    const line = JSON.parse(logged[0]);
    expect(line).toMatchObject({ at: "skill-sessions/chat.runUserTurn", skillId: "s1", model: "gemini-2.5-flash", prompt_version: promptVersionFor("builder") });
    expect(line.reasons).toEqual(["reask_satisfied", "repaired"]);
    expect(logged[0]).not.toContain("USER_TEXT_MARKER");
    expect(logged[0]).not.toContain("REPLY_MARKER");
  });

  it("falls back to the next open intake item when the turn asks nothing, as the reply did before", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const result = await runUserTurn(deps, skill(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(result.assistantMessage.startsWith("Noted.\n")).toBe(true);
    expect(result.assistantMessage.endsWith("\n\nWhat document should this skill write, in everyday words?")).toBe(true);
    expect(result.messages.at(-1)?.asks).toEqual(["document_type"]);
  });

  it("records a decline the colleague stated in the ledger, and refuses one their message does not state or that is already settled", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const example = { item: "output_example", status: "declined", value_summary: "No example exists", evidence: { kind: "user_turn", ref: "we have no example" } };
    // notes.md is one of the skill's files, so the evidence citing it is real (rule R6); its sources are proposable, so the
    // turn proposes them (rule R4).
    const record = settled({ files: [{ id: "f1", name: "notes.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    await objects.writeText(documentFilePath(record.id, "notes.md"), "Site notes.\n", "text/markdown");
    genai.script(
      JSON.stringify({
        assistant_message: "Understood, no example.",
        intake_delta: [
          example,
          example,
          { item: "guardrails", status: "declined", value_summary: "None", evidence: { kind: "user_turn", ref: "no rules" } },
          { item: "does_not_do", status: "not_applicable", value_summary: "n/a", evidence: { kind: "file", ref: "notes.md" } },
        ],
        suggestions: [{ target: "section_sources", proposal: "Draw each section from notes.md.", reason: "It is the uploaded input document.", evidence_ref: "notes.md", requires_confirmation: false }],
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, record, "we have no example", "gemini-2.5-flash", { retry: false, now: deps.now(), actorEmail: "maya.patel@example.com" });
    const logged = warnings(warn);
    warn.mockRestore();
    expect(result.skill.intake_ledger?.slice(1)).toEqual([{ item: "output_example", decision: "declined", by: "maya.patel@example.com", at: "2026-10-02T00:00:00.000Z" }]);
    expect(JSON.parse(logged[0]).reasons).toEqual(["decision_not_allowed", "decision_without_user_turn", "decision_without_user_turn"]);
    expect(result.messages.at(-1)?.intake_delta).toHaveLength(4);
  });

  it("records nothing when the turn reports a decline the colleague's message does not state", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(
      JSON.stringify({
        assistant_message: "Noted.",
        intake_delta: [{ item: "output_example", status: "declined", value_summary: "None", evidence: { kind: "user_turn", ref: "here is the study report" } }],
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, settled(), "here is the study report", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const logged = warnings(warn);
    warn.mockRestore();
    expect(result.skill.intake_ledger).toHaveLength(1);
    expect(JSON.parse(logged[0]).reasons).toEqual(["decision_without_user_turn"]);
  });

  it("logs one line for a clean live turn too, with no reasons", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await runUserTurn(deps, settled(), "It is for study teams", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const logged = warnings(warn);
    warn.mockRestore();
    expect(logged.map((line) => JSON.parse(line))).toEqual([
      { at: "skill-sessions/chat.runUserTurn", skillId: "s1", model: "gemini-2.5-flash", prompt_version: promptVersionFor("builder"), reasons: [] },
    ]);
  });

  it("refuses an accepted id from an earlier reply once a newer reply holds a change with the same local id", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Nonclinical Overview" }));
    const first = await runUserTurn(deps, settled({ document_type: "QCS EZ" }), "add a toxicology section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const stale = first.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    genai.script(JSON.stringify({ assistant_message: "Added that too.", document_type: "Protocol" }));
    const second = await runUserTurn(deps, first.skill, "add a dosing section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const fresh = second.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    expect(stale).toMatch(/:pc-1$/);
    expect(fresh).toMatch(/:pc-1$/);
    expect(fresh).not.toBe(stale);
    await expect(runUserTurn(deps, second.skill, "", "gemini-2.5-flash", { retry: false, now: deps.now(), accept: [stale] })).rejects.toMatchObject({ status: 409, code: "proposal_not_open" });
    expect(second.skill.document_type).toBe("QCS EZ");
  });

  it("holds a document type change the colleague did not ask for, and applies it only on their yes", async () => {
    const { deps, genai } = makeTestDeps();
    const record = settled({ document_type: "QCS EZ" });
    genai.script(JSON.stringify({ assistant_message: "I added a toxicology section.", document_type: "Nonclinical Overview" }));
    const first = await runUserTurn(deps, record, "add a toxicology section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(first.skill.document_type).toBe("QCS EZ");
    expect(first.messages.at(-1)?.pending_confirmations).toEqual([expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f]{6}-t1:pc-1$/), field: "document_type", from: "QCS EZ", to: "Nonclinical Overview", status: "open" })]);
    expect(first.assistantMessage).toBe(
      'I added a toxicology section.\n\nShall I change the document type from "QCS EZ" to "Nonclinical Overview"? Reply yes to apply it, or no to leave it as it is.',
    );
    expect(first.messages.at(-1)?.asks).toEqual(["document_type"]);

    genai.script(JSON.stringify({ assistant_message: "Changed." }));
    const second = await runUserTurn(deps, first.skill, "yes", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(second.skill.document_type).toBe("Nonclinical Overview");
    expect(second.messages.find((m) => m.pending_confirmations?.length)?.pending_confirmations?.[0].status).toBe("accepted");
  });

  it("keeps the saved type and closes the confirmation on a no", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Noted.", document_type: "Nonclinical Overview" }));
    const first = await runUserTurn(deps, settled({ document_type: "QCS EZ" }), "add a toxicology section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    genai.script(JSON.stringify({ assistant_message: "Kept it." }));
    const declined = await runUserTurn(deps, first.skill, "No thanks", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(declined.skill.document_type).toBe("QCS EZ");
    expect(declined.messages.find((m) => m.pending_confirmations?.length)?.pending_confirmations?.[0].status).toBe("declined");
  });

  it("holds a section removal and a section's new condition the message did not ask for, and applies an accepted one by id", async () => {
    const { deps, genai } = makeTestDeps();
    const record = settled({
      sections: [
        { name: "Study phase", content: "Ask.", metadata: { kind: "input", input_key: "study_phase" } },
        { name: "Efficacy", content: "Old efficacy." },
        { name: "Safety", content: "Old safety." },
      ],
    });
    genai.script(
      JSON.stringify({
        assistant_message: "Tidied the outline.",
        removed: ["Safety"],
        sections: [{ name: "Efficacy", content: "Old efficacy.", metadata: { applies_when: { field: "study-phase", one_of: ["Phase 3"] } } }],
      }),
    );
    const first = await runUserTurn(deps, record, "tidy up the purpose wording", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(first.skill.sections.map((s) => s.name)).toEqual(["Study phase", "Efficacy", "Safety"]);
    expect(first.skill.sections[1].metadata ?? null).toBeNull();
    const pending = first.messages.at(-1)?.pending_confirmations ?? [];
    expect(pending.map((item) => [item.field, item.section])).toEqual([
      ["remove_section", "Safety"],
      ["section_applies_when", "Efficacy"],
    ]);
    expect(first.assistantMessage).toContain('Shall I remove the section "Safety"; change when the section "Efficacy" applies');

    genai.script(JSON.stringify({ assistant_message: "Done." }));
    const accepted = pending.find((item) => item.field === "section_applies_when")?.id ?? "";
    const second = await runUserTurn(deps, first.skill, "apply the condition only", "gemini-2.5-flash", { retry: false, now: deps.now(), accept: [accepted] });
    expect(second.skill.sections.map((s) => s.name)).toEqual(["Study phase", "Efficacy", "Safety"]);
    expect(second.skill.sections[1].metadata).toEqual({ applies_when: { field: "study-phase", one_of: ["Phase 3"] } });
  });

  it("holds a new purpose the colleague did not ask for, and takes one when the message is about the purpose", async () => {
    const { deps, genai } = makeTestDeps();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    genai.script(JSON.stringify({ assistant_message: "Added it.", description: "Writes a protocol synopsis for regulators." }));
    const first = await runUserTurn(deps, settled(), "add a safety section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const logged = warnings(warn);
    warn.mockRestore();
    expect(first.skill.description).toBe("Writes a study protocol for authors.");
    expect(first.messages.at(-1)?.pending_confirmations).toEqual([
      expect.objectContaining({ field: "description", from: "Writes a study protocol for authors.", to: "Writes a protocol synopsis for regulators." }),
    ]);
    expect(first.messages.at(-1)?.asks).toEqual(["purpose"]);
    expect(JSON.parse(logged[0]).reasons).toContain("unconfirmed_change");

    genai.script(JSON.stringify({ assistant_message: "Kept." }));
    const confirmed = await runUserTurn(deps, first.skill, "yes", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(confirmed.skill.description).toBe("Writes a protocol synopsis for regulators.");

    const other = makeTestDeps();
    other.genai.script(JSON.stringify({ assistant_message: "Changed.", description: "Writes a protocol synopsis for regulators." }));
    const asked = await runUserTurn(other.deps, settled(), "The purpose is a synopsis for regulators", "gemini-2.5-flash", { retry: false, now: other.deps.now() });
    expect(asked.skill.description).toBe("Writes a protocol synopsis for regulators.");
    expect(asked.messages.at(-1)?.pending_confirmations).toBeUndefined();
  });

  it("removes a section at once when the colleague's message asks for it", async () => {
    const { deps, genai } = makeTestDeps();
    const record = settled({ sections: [{ name: "Efficacy", content: "e" }, { name: "Safety", content: "s" }] });
    genai.script(JSON.stringify({ assistant_message: "Removed it.", removed: ["Safety"] }));
    const result = await runUserTurn(deps, record, "Please delete the Safety section", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(result.skill.sections.map((s) => s.name)).toEqual(["Efficacy"]);
    expect(result.messages.at(-1)?.pending_confirmations).toBeUndefined();
  });

  it("turns a proposed document type for a skill with none into a held change, not a write", async () => {
    const { deps, genai, objects } = makeTestDeps();
    // The file the evidence cites is one of the skill's (rule R6), and each turn proposes what the evidence allows (R4).
    const record = skill({ files: [{ id: "f1", name: "XY-1234 protocol.docx", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    await objects.writeText(documentFilePath(record.id, "XY-1234 protocol.docx"), "Protocol text.\n", "text/plain");
    const sources = { target: "section_sources", proposal: "Draw each section from XY-1234 protocol.docx.", reason: "It is the uploaded protocol.", evidence_ref: "XY-1234 protocol.docx", requires_confirmation: false };
    genai.script(
      JSON.stringify({
        assistant_message: "This looks like a protocol.",
        intake_delta: [{ item: "document_type", status: "proposed", value_summary: "Protocol", evidence: { kind: "file", ref: "XY-1234 protocol.docx" } }],
        suggestions: [sources],
      }),
    );
    const first = await runUserTurn(deps, record, "here are my files", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(first.skill.document_type).toBe("");
    expect(first.messages.at(-1)?.pending_confirmations).toEqual([expect.objectContaining({ field: "document_type", from: "", to: "Protocol", reason: "Taken from the file XY-1234 protocol.docx." })]);
    expect(first.assistantMessage).toContain('Shall I set the document type to "Protocol"?');
    genai.script(JSON.stringify({ assistant_message: "Set.", suggestions: [sources] }));
    const second = await runUserTurn(deps, first.skill, "ok", "gemini-2.5-flash", { retry: false, now: deps.now() });
    expect(second.skill.document_type).toBe("Protocol");
  });

  it("keeps the turn's suggestions, input declarations and structuring questions on the reply without applying them", async () => {
    const { deps, genai } = makeTestDeps();
    const record = settled({ sections: [{ name: "Efficacy", content: "e" }] });
    genai.script(
      JSON.stringify({
        assistant_message: "I can propose sources.",
        suggestions: [{ target: "section_sources", proposal: "Efficacy draws on the CSR", reason: "The upload is named CSR", evidence_ref: "csr.pdf", requires_confirmation: true }],
        input_declarations: [{ section: "Efficacy", input_key: "study_phase", question: "Which phase is the study?", applies_when: { field: "study-phase", one_of: ["Phase 3"] } }],
        structuring_questions: ["Is this an amendment?"],
      }),
    );
    const result = await runUserTurn(deps, record, "ask the author for the study phase", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const reply = result.messages.at(-1);
    expect(reply?.suggestions).toEqual([expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f]{6}-t1:sg-1$/), target: "section_sources", reason: "The upload is named CSR", status: "open", action: "" })]);
    expect(reply?.input_declarations).toEqual([{ section: "Efficacy", input_key: "study_phase", question: "Which phase is the study?", applies_when: { field: "study-phase", one_of: ["Phase 3"] } }]);
    expect(reply?.structuring_questions).toEqual(["Is this an amendment?"]);
    // Each is held for the colleague's yes (the section's own condition names itself, so its yes would be refused).
    expect(reply?.pending_confirmations?.map((change) => change.field)).toEqual(["input_section", "structuring_question"]);
    expect(result.skill.sections).toEqual([{ name: "Efficacy", content: "e" }]);
    expect(result.skill.structuring_questions ?? []).toEqual([]);
  });

  it("drops malformed structured entries without failing the turn, and logs the reason code", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(
      JSON.stringify({
        assistant_message: "Noted.",
        asks: [{ item: "no_such_item", question: "?", why_it_matters: "" }],
        suggestions: "not a list",
        pending_confirmations: [{ field: "department", from: "", to: "x", reason: "" }],
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const logged = warnings(warn);
    warn.mockRestore();
    expect(result.live).toBe(true);
    expect(result.messages.at(-1)?.pending_confirmations).toBeUndefined();
    expect(JSON.parse(logged[0]).reasons).toContain("malformed_entry");
  });

  it("requests the structured fields in the response schema", () => {
    const properties = Object.keys((TURN_JSON_SCHEMA as { properties: Record<string, unknown> }).properties);
    expect(properties).toEqual(expect.arrayContaining(["intake_delta", "asks", "suggestions", "pending_confirmations", "input_declarations", "structuring_questions"]));
  });
});

describe("the structured turn under adversarial replies", () => {
  const settled = (overrides: Record<string, unknown> = {}) =>
    skill({
      name: "Alpha Skill",
      document_type: "Protocol",
      description: "Writes a study protocol for authors.",
      intake_ledger: [{ item: "template", decision: "no_template", by: "owner@example.com", at: "2026-10-01T00:00:00.000Z" }],
      ...overrides,
    });
  const warnings = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[0]));
  const conductLine = (logged: string[]) => logged.map((line) => JSON.parse(line)).find((line) => line.at === "skill-sessions/chat.runUserTurn");
  const templateFile = { id: "f1", name: "template.md", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" };
  const turnOf = (deps: Awaited<ReturnType<typeof makeTestDeps>>["deps"]) => (record: SkillRecord, text: string, extra: Record<string, unknown> = {}) =>
    runUserTurn(deps, record, text, "gemini-2.5-flash", { retry: false, now: deps.now(), ...extra });

  it("runs the guards on the colleague's own (empty) words on an accept sent with no text: a rename and a type stay as accepted", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Added it.", name: "Beta Skill" }));
    const first = await turn(settled(), "add a safety section");
    const rename = first.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    genai.script(JSON.stringify({ assistant_message: "Renamed.", name: "Delta Skill" }));
    const second = await turn(first.skill, "", { accept: [rename] });
    expect(second.skill.name).toBe("Beta Skill");
    expect(second.messages.at(-1)?.pending_confirmations).toEqual([expect.objectContaining({ field: "name", from: "Beta Skill", to: "Delta Skill" })]);

    genai.script(JSON.stringify({ assistant_message: "Noted.", document_type: "Clinical protocol" }));
    const third = await turn(second.skill, "add a dosing section");
    const retype = third.messages.at(-1)?.pending_confirmations?.find((item) => item.field === "document_type")?.id ?? "";
    genai.script(JSON.stringify({ assistant_message: "Changed.", document_type: "Unrequested type" }));
    const fourth = await turn(third.skill, "", { accept: [retype] });
    expect(fourth.skill.document_type).toBe("Clinical protocol");
  });

  it("answers only what the reply asked to confirm with a bare yes; its other suggestions lapse", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const turn = turnOf(deps);
    const record = skill({ name: "My Skill", files: [templateFile] });
    await objects.writeText(documentFilePath(record.id, "template.md"), ["1.0 Purpose", "t", "2.0 Scope", "t", "3.0 Procedure", "t", "4.0 Records", "t"].join("\n"), "text/markdown");
    const six = Array.from({ length: 6 }, (_, i) => ({ target: "guardrails", proposal: `PROPOSAL_${i}`, reason: "r", evidence_ref: "", requires_confirmation: true }));
    genai.script(JSON.stringify({ assistant_message: "Noted.", suggestions: six }));
    const first = await turn(record, "draft from the template");
    expect(first.messages.at(-1)?.confirms).toEqual([expect.stringMatching(/-t1:sg-outline$/)]);
    genai.script(JSON.stringify({ assistant_message: "Used it." }));
    const second = await turn(first.skill, "yes");
    const offered = second.messages.find((m) => m.suggestions?.length === 7)?.suggestions ?? [];
    expect(offered.filter((item) => item.status === "accepted").map((item) => item.id)).toEqual(first.messages.at(-1)?.confirms);
    expect(offered.filter((item) => item.status === "lapsed")).toHaveLength(6);
    expect(String(genai.requests[1].systemInstruction)).not.toContain("PROPOSAL_");
  });

  it("S12: a no to a confirmation declines the confirmation only, never an intake item asked in prose", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    const prose = "Do you have an example of the finished document? Attach it if you do, or tell me you have none.";
    genai.script(JSON.stringify({ assistant_message: `Added it. ${prose}`, document_type: "Nonclinical Overview" }));
    const first = await turn(settled({ document_type: "QCS EZ" }), "add a toxicology section");
    genai.script(JSON.stringify({ assistant_message: "Kept it." }));
    const second = await turn(first.skill, "no");
    expect(second.skill.document_type).toBe("QCS EZ");
    expect(second.messages.find((m) => m.pending_confirmations?.length)?.pending_confirmations?.[0].status).toBe("declined");
    expect(second.skill.intake_ledger).toHaveLength(1);
  });

  it("never shows a re-ask in other words: a repair that keeps it is replaced by the service's own reply, and logged", async () => {
    const { deps, genai } = makeTestDeps();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const paraphrase = "Got it. Which kind of document is this for?";
    genai.script(
      JSON.stringify({
        assistant_message: paraphrase,
        asks: [{ item: "document_type", question: "What document should this skill write, in everyday words?", why_it_matters: "x" }],
      }),
    );
    // The repair drops the ask but keeps the question in its prose.
    genai.script(JSON.stringify({ assistant_message: paraphrase }));
    const result = await turnOf(deps)(settled(), "It is for study teams");
    const line = conductLine(warnings(warn));
    warn.mockRestore();
    expect(genai.requests).toHaveLength(2);
    expect(String(genai.requests[1].systemInstruction)).toContain("Remove that question from asks and from assistant_message.");
    expect(result.assistantMessage).not.toContain("Which kind of document");
    expect(result.assistantMessage).toBe("Got it.\n\nWhich sections should the document have, in order?");
    expect(result.messages.at(-1)?.asks).toEqual(["outline"]);
    // The repaired reply's question in prose is removed; nothing was left that could not be.
    expect(line.reasons).toEqual(["reask_satisfied", "repaired", "stray_question"]);
  });

  it("removes a question the model asked in prose with no ask, and ends with the one question the service plans", async () => {
    const { deps, genai } = makeTestDeps();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    genai.script(JSON.stringify({ assistant_message: "Got it. What kind of document is it?" }));
    const result = await turnOf(deps)(settled(), "It is for study teams");
    const line = conductLine(warnings(warn));
    warn.mockRestore();
    expect(genai.requests).toHaveLength(1);
    expect(result.assistantMessage).toBe("Got it.\n\nWhich sections should the document have, in order?");
    expect(result.messages.at(-1)?.asks).toEqual(["outline"]);
    expect(line.reasons).toEqual(["stray_question"]);
  });

  it("holds a removal the message refuses in a negated clause, and removes the one it asks for", async () => {
    const { deps, genai } = makeTestDeps();
    const record = settled({ sections: [{ name: "Safety", content: "s" }, { name: "Summary", content: "u" }, { name: "Efficacy", content: "e" }] });
    genai.script(JSON.stringify({ assistant_message: "Done.", removed: ["Safety", "Summary"] }));
    const result = await turnOf(deps)(record, "don't remove Safety, take out the Summary section");
    expect(result.skill.sections.map((s) => s.name)).toEqual(["Safety", "Efficacy"]);
    expect(result.messages.at(-1)?.pending_confirmations).toEqual([expect.objectContaining({ field: "remove_section", section: "Safety" })]);
  });

  it("reads 'yes, but ...' as a yes plus a message, and marks a hold the next message passes by as lapsed", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Nonclinical Overview" }));
    const first = await turn(settled({ document_type: "QCS EZ" }), "add a toxicology section");
    genai.script(JSON.stringify({ assistant_message: "Renamed.", name: "Dose table" }));
    const second = await turn(first.skill, "yes, but call it Dose table");
    expect(second.skill.document_type).toBe("Nonclinical Overview");
    expect(second.skill.name).toBe("Dose table");

    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Protocol" }));
    const third = await turn(second.skill, "add a dosing section");
    genai.script(JSON.stringify({ assistant_message: "Added." }));
    const fourth = await turn(third.skill, "add a renal section");
    const held = fourth.messages.find((m) => m.pending_confirmations?.some((item) => item.to === "Protocol"));
    expect(held?.pending_confirmations?.[0].status).toBe("lapsed");
    expect(fourth.skill.document_type).toBe("Nonclinical Overview");
  });

  it("keeps an accept when the assistant then fails: a 200 reply naming what was applied, with a reason code", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Nonclinical Overview" }));
    const first = await turn(settled({ document_type: "QCS EZ" }), "add a toxicology section");
    genai.script(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const second = await turn(first.skill, "yes");
    const line = conductLine(warnings(warn));
    warn.mockRestore();
    errorSpy.mockRestore();
    expect(second.live).toBe(false);
    expect(second.skill.document_type).toBe("Nonclinical Overview");
    expect(second.assistantMessage).toContain('I applied what you decided. Accepted: change the document type from "QCS EZ" to "Nonclinical Overview". The assistant is unavailable right now');
    expect(line).toMatchObject({ prompt_version: "offline", reasons: ["model_unavailable_after_accept"] });
  });

  it("never offers a template's outline again once accepted, even for a template of two sections", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const turn = turnOf(deps);
    const record = skill({ name: "My Skill", files: [templateFile] });
    await objects.writeText(documentFilePath(record.id, "template.md"), ["1.0 Purpose", "t", "2.0 Scope", "t"].join("\n"), "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const first = await turn(record, "draft from the template");
    expect(first.messages.at(-1)?.suggestions?.[0]).toMatchObject({ action: "template_outline", outline: ["Purpose", "Scope"] });
    genai.script(JSON.stringify({ assistant_message: "Used it." }));
    const second = await turn(first.skill, "yes");
    expect(second.skill.sections.map((s) => s.name)).toEqual(["Purpose", "Scope"]);
    expect(second.skill.intake_ledger).toEqual([expect.objectContaining({ item: "template_outline", decision: "confirmed", ref: "template.md" })]);
    expect((second.messages.at(-1)?.suggestions ?? []).some((item) => item.action === "template_outline")).toBe(false);
    genai.script(JSON.stringify({ assistant_message: "Noted again." }));
    const third = await turn(second.skill, "add a note to the scope");
    expect((third.messages.at(-1)?.suggestions ?? []).some((item) => item.action === "template_outline")).toBe(false);
  });

  it("keeps a pending document type with its own value and reason, and holds a different main-field value as its own entry", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(
      JSON.stringify({
        assistant_message: "Noted.",
        document_type: "Nonclinical Overview",
        pending_confirmations: [{ field: "document_type", from: "QCS EZ", to: "Toxicology Summary", reason: "The headings are toxicology headings." }],
      }),
    );
    const result = await turnOf(deps)(settled({ document_type: "QCS EZ" }), "add a toxicology section");
    const pending = result.messages.at(-1)?.pending_confirmations ?? [];
    expect(pending.map((item) => [item.to, item.reason])).toEqual([
      ["Nonclinical Overview", "The skill already has a document type, and your message did not ask to change it."],
      ["Toxicology Summary", "The headings are toxicology headings."],
    ]);
  });
});

describe("reply-bound ids and conflicting holds", () => {
  const settled = (overrides: Record<string, unknown> = {}) =>
    skill({
      name: "Alpha Skill",
      document_type: "QCS EZ",
      description: "Writes a study protocol for authors.",
      intake_ledger: [{ item: "template", decision: "no_template", by: "owner@example.com", at: "2026-10-01T00:00:00.000Z" }],
      ...overrides,
    });
  const turnOf = (deps: Awaited<ReturnType<typeof makeTestDeps>>["deps"]) => (record: SkillRecord, text: string, extra: Record<string, unknown> = {}) =>
    runUserTurn(deps, record, text, "gemini-2.5-flash", { retry: false, now: deps.now(), ...extra });

  it("refuses an id from another skill's reply at the same turn number", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Nonclinical Overview" }));
    const a = await turn(settled({ id: "s1" }), "add a toxicology section");
    genai.script(JSON.stringify({ assistant_message: "Added it.", document_type: "Protocol" }));
    const b = await turn(settled({ id: "s2" }), "add a toxicology section");
    const foreign = b.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    const own = a.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    expect(foreign).toMatch(/-t1:pc-1$/);
    expect(own).toMatch(/-t1:pc-1$/);
    expect(foreign).not.toBe(own);
    await expect(turn(a.skill, "", { accept: [foreign] })).rejects.toMatchObject({ status: 409, code: "proposal_not_open" });
    expect(a.skill.document_type).toBe("QCS EZ");
  });

  // The verifier's R1/R2 sequence: R1 holds the type from "QCS EZ"; a card answer brings a reply holding R2 from the
  // same value; R2 is applied, so R1 was made from a value the skill no longer has.
  async function twoHolds() {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify({ assistant_message: "Renamed and retyped.", document_type: "Nonclinical Overview", name: "Beta Skill" }));
    const first = await turn(settled(), "add a toxicology section");
    const holds = first.messages.at(-1)?.pending_confirmations ?? [];
    const r1 = holds.find((change) => change.field === "document_type")!.id;
    const rename = holds.find((change) => change.field === "name")!.id;
    genai.script(JSON.stringify({ assistant_message: "Renamed it.", document_type: "Clinical protocol" }));
    const second = await turn(first.skill, "", { accept: [rename] });
    const r2 = second.messages.at(-1)?.pending_confirmations?.find((change) => change.field === "document_type")!.id ?? "";
    return { deps, genai, turn, second, r1, r2 };
  }
  const holdOf = (messages: readonly SkillMessage[], id: string) => messages.flatMap((message) => message.pending_confirmations ?? []).find((change) => change.id === id);

  it("lapses a hold made from a value the field no longer has, says what it is now, and refuses a card that accepts it", async () => {
    const { genai, turn, second, r1, r2 } = await twoHolds();
    expect(holdOf(second.messages, r1)?.status).toBe("open");
    genai.script(JSON.stringify({ assistant_message: "Changed the document type." }));
    const third = await turn(second.skill, "", { accept: [r2] });
    expect(third.skill.document_type).toBe("Clinical protocol");
    expect(holdOf(third.messages, r1)).toMatchObject({ status: "lapsed", now: "Clinical protocol" });
    await expect(turn(third.skill, "", { accept: [r1] })).rejects.toMatchObject({
      status: 409,
      code: "proposal_not_open",
      message: expect.stringContaining('the document type changed since it was proposed and is now "Clinical protocol"'),
    });
    expect(third.skill.document_type).toBe("Clinical protocol");
  });

  it("stores a hold as lapsed, with its value now, when it refuses a card answer for it", async () => {
    const { deps, genai, turn, second, r1 } = await twoHolds();
    expect(holdOf(second.messages, r1)?.status).toBe("open");
    // The record holds a document type retyped by hand, so the hold's "from" no longer matches.
    const edited = { ...second.skill, document_type: "Clinical protocol" };
    genai.script(JSON.stringify({ assistant_message: "Unused." }));
    await expect(turn(edited, "", { accept: [r1] })).rejects.toMatchObject({ status: 409, code: "proposal_not_open" });
    const stored = await deps.skills.messages(second.skill.id);
    expect(holdOf(stored, r1)).toMatchObject({ status: "lapsed", now: "Clinical protocol" });
    expect(stored).toHaveLength(second.messages.length);
  });

  it("writes nothing when it refuses a card answer for a hold that was already lapsed", async () => {
    const { deps, genai, turn, second, r1 } = await twoHolds();
    const edited = { ...second.skill, document_type: "Clinical protocol" };
    genai.script(JSON.stringify({ assistant_message: "Unused." }));
    await expect(turn(edited, "", { accept: [r1] })).rejects.toMatchObject({ status: 409, code: "proposal_not_open" });
    const rows = () => [...(deps.db as MemoryDatabase).rows.values()].reduce((sum, table) => sum + table.length, 0);
    const version = (await deps.skills.getCurrent(second.skill.id))!.rowVersion;
    const before = rows();
    await expect(turn(edited, "", { accept: [r1] })).rejects.toMatchObject({ status: 409, code: "proposal_not_open" });
    expect((await deps.skills.getCurrent(second.skill.id))!.rowVersion).toBe(version);
    expect(rows()).toBe(before);
  });

  it("with both holds in one request, applies the current one, lapses the other and names only what was applied", async () => {
    const { genai, turn, second, r1, r2 } = await twoHolds();
    genai.script(JSON.stringify({ assistant_message: "Changed the document type." }));
    const third = await turn(second.skill, "", { accept: [r1, r2] });
    expect(third.skill.document_type).toBe("Clinical protocol");
    expect(third.messages.at(-2)).toMatchObject({ role: "user", text: 'Accepted: change the document type from "QCS EZ" to "Clinical protocol".' });
    expect(holdOf(third.messages, r1)).toMatchObject({ status: "lapsed", now: "Clinical protocol" });
    expect(holdOf(third.messages, r2)?.status).toBe("accepted");
  });

  it("S2b: asks two document type values as a choice, a bare yes takes neither, and an accept by id takes the one chosen", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    const reply = JSON.stringify({
      assistant_message: "Noted.",
      document_type: "Nonclinical Overview",
      pending_confirmations: [{ field: "document_type", from: "QCS EZ", to: "Toxicology Summary", reason: "The headings are toxicology headings." }],
    });
    genai.script(reply);
    const first = await turn(settled(), "add a toxicology section");
    expect(first.assistantMessage).toContain('Which document type do you want: "Nonclinical Overview" or "Toxicology Summary"?');
    expect(first.assistantMessage).not.toContain("Reply yes to apply all of these");
    expect(first.messages.at(-1)?.confirms).toEqual([]);
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const second = await turn(first.skill, "yes");
    expect(second.skill.document_type).toBe("QCS EZ");
    expect(second.messages.find((m) => m.pending_confirmations?.length === 2)?.pending_confirmations?.map((item) => item.status)).toEqual(["lapsed", "lapsed"]);

    const other = makeTestDeps();
    other.genai.script(reply);
    const held = await turnOf(other.deps)(settled(), "add a toxicology section");
    const chosen = held.messages.at(-1)?.pending_confirmations?.find((item) => item.to === "Toxicology Summary")?.id ?? "";
    other.genai.script(JSON.stringify({ assistant_message: "Changed." }));
    const picked = await turnOf(other.deps)(held.skill, "", { accept: [chosen] });
    expect(picked.skill.document_type).toBe("Toxicology Summary");
  });

  it("after an outline accept, asks the template's purpose and the turn's purpose as a choice that a bare yes does not take", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const turn = turnOf(deps);
    const record = skill({
      name: "My Skill",
      description: "Writes a deviation summary for quality reviewers.",
      files: [{ id: "f1", name: "template.md", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }],
    });
    await objects.writeText(documentFilePath(record.id, "template.md"), ["1.0 Purpose", "t", "2.0 Scope", "t", "3.0 Procedure", "t", "4.0 Records", "t"].join("\n"), "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const first = await turn(record, "draft from the template");
    genai.script(JSON.stringify({ assistant_message: "Used it.", description: "Writes a deviation report for site leads." }));
    const second = await turn(first.skill, "yes");
    const purposes = (second.messages.at(-1)?.pending_confirmations ?? []).filter((item) => item.field === "description");
    expect(purposes).toHaveLength(2);
    expect(second.assistantMessage).toContain("Which purpose do you want:");
    // One question: the choice only. What else the reply holds waits for the next reply, and a bare yes takes nothing.
    expect(second.assistantMessage.endsWith("?")).toBe(true);
    expect(second.assistantMessage.split("?")).toHaveLength(2);
    expect(second.messages.at(-1)?.confirms).toEqual([]);
    const deferred = [...(second.messages.at(-1)?.pending_confirmations ?? []), ...(second.messages.at(-1)?.suggestions ?? [])].filter((item) => item.status === "pending");
    expect(deferred.length).toBeGreaterThan(0);
    expect(deferred.some((item) => "field" in item && item.field === "description")).toBe(false);

    const chosen = purposes.find((item) => item.to === "Writes a deviation report for site leads.")?.id ?? "";
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const third = await turn(second.skill, "", { accept: [chosen] });
    expect(third.skill.description).toBe("Writes a deviation report for site leads.");
    // The deferred holds are asked with the yes question on this reply, with fresh ids.
    const reply = third.messages.at(-1);
    expect(third.assistantMessage).toContain("Reply yes to apply");
    expect(reply?.confirms?.length).toBe(deferred.length);
    expect(reply?.confirms?.every((id) => !deferred.some((item) => item.id === id))).toBe(true);
    expect(third.messages.at(-3)?.pending_confirmations?.filter((item) => item.status === "pending")).toEqual([]);
  });

  it("takes nothing with a bare yes to a choice question", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const turn = turnOf(deps);
    const record = skill({
      name: "My Skill",
      description: "Writes a deviation summary for quality reviewers.",
      files: [{ id: "f1", name: "template.md", kind: "template", stage: "creation", content_type: "", size: 0, uploaded_by: "" }],
    });
    await objects.writeText(documentFilePath(record.id, "template.md"), ["1.0 Purpose", "t", "2.0 Scope", "t", "3.0 Procedure", "t", "4.0 Records", "t"].join("\n"), "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const first = await turn(record, "draft from the template");
    genai.script(JSON.stringify({ assistant_message: "Used it.", description: "Writes a deviation report for site leads." }));
    const second = await turn(first.skill, "yes");
    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const third = await turn(second.skill, "yes");
    expect(third.skill.description).toBe("Writes a deviation summary for quality reviewers.");
  });
});

describe("the turn validator on the chat path", () => {
  // A skill whose next open intake item is the outline, and whose only proposal is the standard guardrails.
  const settled = () =>
    skill({
      name: "Protocol skill",
      document_type: "Protocol",
      description: "Writes a study protocol for authors.",
      intake_ledger: [{ item: "template", decision: "no_template", by: "owner@example.com", at: "2026-10-01T00:00:00.000Z" }],
    });
  const conductLine = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => JSON.parse(String(call[0]))).find((line) => line.at === "skill-sessions/chat.runUserTurn");
  const purpose = { item: "purpose", status: "answered", value_summary: "For study teams", evidence: { kind: "user_turn", ref: "It is for study teams" } };
  const unsourced = { item: "output_example", status: "answered", value_summary: "An example", evidence: { kind: "file", ref: "missing-example.docx" } };
  const noReason = { item: "outline", question: "Which sections should it have?", why_it_matters: " " };

  it("builds the reply itself when the repair breaks a rule too: the valid captures, the proposals and the next question", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "REPLY_MARKER Noted.", intake_delta: [purpose, unsourced], asks: [noReason] }));
    genai.script(JSON.stringify({ assistant_message: "REPAIR_MARKER Noted.", intake_delta: [purpose, unsourced], asks: [noReason] }));
    genai.script(JSON.stringify({ assistant_message: "NEVER_CALLED" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, settled(), "It is for study teams", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    // Exactly one extra model call, however the repair turns out.
    expect(genai.requests).toHaveLength(2);
    const repair = String(genai.requests[1].systemInstruction);
    expect(repair).toContain("Give the question about sections (outline) a why_it_matters");
    expect(repair).toContain('names "missing-example.docx", which is not a file of this skill');
    expect(result.assistantMessage).not.toContain("_MARKER");
    expect(result.assistantMessage.startsWith("I noted purpose: For study teams.")).toBe(true);
    expect(result.assistantMessage).not.toContain("An example");
    expect(result.assistantMessage).toContain("I can propose the must-not-do rules from the standard governance rules");
    expect(result.assistantMessage.endsWith("\n\nWhich sections should the document have, in order?")).toBe(true);
    const reply = result.messages.at(-1);
    expect(reply?.asks).toEqual(["outline"]);
    expect(reply?.intake_delta).toEqual([purpose]);
    expect(reply?.suggestions).toEqual([expect.objectContaining({ target: "guardrails", status: "open", requires_confirmation: true })]);
    expect(line.reasons).toEqual(["ask_without_reason", "bad_evidence", "fallback_turn"]);
  });

  it("makes the repair call only with what is left of the turn's budget, and none when too little is left", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const slow = makeTestDeps();
      // The first call takes 100 s: the repair gets the 70 s left of the turn's 170 s, under the usual 120 s.
      slow.genai.script(() => {
        clock.mockReturnValue(1_100_000);
        return JSON.stringify({ assistant_message: "Noted.", asks: [noReason] });
      });
      slow.genai.script(JSON.stringify({ assistant_message: "Noted." }));
      const repaired = await runUserTurn(slow.deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: slow.deps.now() });
      expect(slow.genai.requests.map((request) => request.timeoutMs)).toEqual([120_000, 70_000]);
      expect(repaired.assistantMessage.startsWith("Noted.")).toBe(true);

      clock.mockReturnValue(1_000_000);
      const late = makeTestDeps();
      // The first call takes 160 s: too little is left for a repair, so the service's reply stands in at once.
      late.genai.script(() => {
        clock.mockReturnValue(1_160_000);
        return JSON.stringify({ assistant_message: "REPLY_MARKER Noted.", asks: [noReason] });
      });
      late.genai.script(JSON.stringify({ assistant_message: "NEVER_CALLED" }));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const fallback = await runUserTurn(late.deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: late.deps.now() });
      const line = conductLine(warn);
      warn.mockRestore();
      expect(late.genai.requests).toHaveLength(1);
      expect(fallback.assistantMessage).not.toContain("REPLY_MARKER");
      expect(line.reasons).toEqual(["ask_without_reason", "fallback_turn"]);
    } finally {
      clock.mockRestore();
    }
  });

  it("uses the fallback, not an error, when the repair call itself fails", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "REPLY_MARKER Noted.", asks: [noReason] }));
    genai.script(new GenAIError(502, "unavailable"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    errorSpy.mockRestore();
    expect(result.live).toBe(true);
    expect(genai.requests).toHaveLength(2);
    expect(result.assistantMessage).not.toContain("REPLY_MARKER");
    expect(line.reasons).toEqual(["ask_without_reason", "fallback_turn"]);
  });

  it("never writes an invented dose in a skill-wide field: the empty description is refused and the fallback leaves it unset", async () => {
    const { deps, genai } = makeTestDeps();
    const record = skill({ ...settled(), description: "" });
    const invented = { assistant_message: "Noted.", description: "Writes the dosing note for 50 mg tablets." };
    genai.script(JSON.stringify(invented));
    genai.script(JSON.stringify(invented));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, record, "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    expect(genai.requests).toHaveLength(2);
    expect(String(genai.requests[1].systemInstruction)).toContain("Remove 50 mg in description");
    expect(result.skill.description).toBe("");
    expect(JSON.stringify(result.skill)).not.toContain("50 mg");
    expect(line.reasons).toContain("ungrounded_value");
    expect(line.reasons.at(-1)).toBe("fallback_turn");
  });

  it("never saves an invented value in any field: the instructions and a change to confirm are refused and the fallback keeps neither", async () => {
    const { deps, genai } = makeTestDeps();
    const invented = {
      assistant_message: "Noted.",
      instructions: "Give 75 mg for study ZZ-1234.",
      pending_confirmations: [{ field: "name", from: "Protocol skill", to: "ZZ-1234 dosing", reason: "It names the study." }],
    };
    genai.script(JSON.stringify(invented));
    genai.script(JSON.stringify(invented));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    expect(String(genai.requests[1].systemInstruction)).toContain("Remove 75 mg in instructions");
    expect(String(genai.requests[1].systemInstruction)).toContain("Remove ZZ-1234 in change to name");
    expect(JSON.stringify(result.skill)).not.toMatch(/75 mg|ZZ-1234/);
    expect(JSON.stringify(result.messages.at(-1))).not.toMatch(/75 mg|ZZ-1234/);
    expect(line.reasons).toEqual(["ungrounded_value", "fallback_turn"]);
  });

  it("uses the fallback when removing the stray questions leaves nothing of the reply", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Which kind of document is this for? Please list the things the drafts must stay away from." }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, skill({ ...settled(), guardrails: "Never guess a dose." }), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    expect(genai.requests).toHaveLength(1);
    expect(result.assistantMessage).toBe("I read your message.\n\nWhich sections should the document have, in order?");
    expect(line.reasons).toEqual(["stray_question", "fallback_turn"]);
  });

  it("judges the turn on the intake the guarded path reaches: a held removal keeps the outline settled, so asking it is a re-ask", async () => {
    const { deps, genai } = makeTestDeps();
    // The message does not ask to delete Efficacy, so the removal is held for a yes and the outline stays settled. An
    // unguarded preview would have removed it and taken the ask as a valid one.
    const record = skill({ ...settled(), sections: [{ name: "Efficacy", content: "**Expectation:** Efficacy results." }] });
    const reask = { item: "outline", question: "Which sections should the document have, in order?", why_it_matters: "The sections are what the drafter writes." };
    genai.script(JSON.stringify({ assistant_message: "Noted.", removed: ["Efficacy"], asks: [reask] }));
    genai.script(JSON.stringify({ assistant_message: "Noted.", removed: ["Efficacy"] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, record, "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    expect(String(genai.requests[1].systemInstruction)).toContain("Do not ask about sections (outline): it is already settled.");
    expect(result.skill.sections.map((item) => item.name)).toEqual(["Efficacy"]);
    expect(line.reasons.slice(0, 2)).toEqual(["reask_satisfied", "repaired"]);
  });

  it("counts the turn's budget from the start of the turn, before the store reads", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const { deps, genai } = makeTestDeps();
      // The reads before the first model call take 100 s; the call itself none. The repair gets the 70 s that are left.
      const list = deps.skills.list.bind(deps.skills);
      vi.spyOn(deps.skills, "list").mockImplementation(async () => {
        clock.mockReturnValue(1_100_000);
        return list();
      });
      genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [noReason] }));
      genai.script(JSON.stringify({ assistant_message: "Noted." }));
      await runUserTurn(deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
      expect(genai.requests.map((request) => request.timeoutMs)).toEqual([120_000, 70_000]);
    } finally {
      clock.mockRestore();
    }
  });

  it("validates a turn that asks for a build from the examples when the build will not run (no output file)", async () => {
    const { deps, genai, objects } = makeTestDeps();
    const record = skill({ ...settled(), files: [{ id: "f1", name: "input.md", kind: "reference", stage: "creation", content_type: "", size: 0, uploaded_by: "" }] });
    await objects.writeText(documentFilePath(record.id, "input.md"), "Input text.\n", "text/markdown");
    genai.script(JSON.stringify({ assistant_message: "REPLY_MARKER Building.", build_from_examples: true, asks: [noReason] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await runUserTurn(deps, record, "build the skill from the files", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    errorSpy.mockRestore();
    // The flag alone does not exempt the turn: it is refused (R3, R4), the repair is tried, and the fallback stands in.
    expect(genai.requests).toHaveLength(2);
    expect(result.assistantMessage).not.toContain("REPLY_MARKER");
    expect(line.reasons).toContain("ask_without_reason");
    expect(line.reasons.at(-1)).toBe("fallback_turn");
  });

  it("checks a clean turn once and makes no repair call", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify({ assistant_message: "Noted.", asks: [{ ...noReason, why_it_matters: "The sections are what the drafter writes." }] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await runUserTurn(deps, settled(), "hello", "gemini-2.5-flash", { retry: false, now: deps.now() });
    const line = conductLine(warn);
    warn.mockRestore();
    expect(genai.requests).toHaveLength(1);
    expect(line.reasons).toEqual([]);
  });
});

describe("the prompts the colleague describes (input declarations and structuring questions)", () => {
  // A settled synthetic skill for an invented product, with two evidence sections and no input section yet.
  const settled = (overrides: Record<string, unknown> = {}) =>
    skill({
      name: "ZX-77 batch summary",
      document_type: "Batch summary",
      description: "Writes the batch summary for the ZX-77 quality team.",
      intake_ledger: [{ item: "template", decision: "no_template", by: "owner@example.com", at: "2026-10-01T00:00:00.000Z" }],
      sections: [
        { name: "Release results", content: "**Expectation:** The release results." },
        { name: "Sterility", content: "**Expectation:** The sterility results." },
      ],
      ...overrides,
    });
  const turnOf = (deps: Awaited<ReturnType<typeof makeTestDeps>>["deps"]) => (record: SkillRecord, text: string, extra: Record<string, unknown> = {}) =>
    runUserTurn(deps, record, text, "gemini-2.5-flash", { retry: false, now: deps.now(), ...extra });
  const declares = {
    assistant_message: "I will ask the author for the batch number, and whether the product is sterile.",
    input_declarations: [
      { section: "Batch number", input_key: "batch_number", question: "Which batch is this summary for?" },
      { section: "Product type", input_key: "product_type", question: "Is the product sterile or non-sterile?" },
    ],
    sections: [{ name: "Sterility", content: "**Expectation:** The sterility results.", metadata: { applies_when: { field: "product-type", one_of: ["Sterile"] } } }],
    structuring_questions: ["Is this an amendment?"],
  };
  const MESSAGE = "Ask the author for the batch number. If the product is sterile then include the Sterility section. Also ask whether this is an amendment.";
  const warnings = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => String(call[0]));
  const statusesOf = (messages: readonly SkillMessage[]) => messages.find((message) => message.pending_confirmations?.length)?.pending_confirmations?.map((change) => change.status);

  it("holds each declaration and structuring question for the colleague's yes, with ids in confirms, and applies none of them", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(JSON.stringify(declares));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = await turnOf(deps)(settled(), MESSAGE);
    const logged = warnings(warn);
    warn.mockRestore();
    const reply = first.messages.at(-1)!;
    expect(reply.pending_confirmations?.map((change) => [change.field, change.section, change.to])).toEqual([
      ["input_section", "Batch number", "batch_number"],
      ["input_section", "Product type", "product_type"],
      ["section_applies_when", "Sterility", "when product-type is Sterile"],
      ["structuring_question", "", "Is this an amendment?"],
    ]);
    expect(reply.pending_confirmations?.every((change) => /^[0-9a-f]{6}-t1:pc-\d$/.test(change.id) && change.status === "open")).toBe(true);
    expect(reply.confirms).toEqual(reply.pending_confirmations?.map((change) => change.id));
    expect(first.assistantMessage).toContain(
      'Shall I add an input section "Batch number" that asks the author "Which batch is this summary for?"; add an input section "Product type" that asks the author "Is the product sterile or non-sterile?"; change when the section "Sterility" applies, from always to when product-type is Sterile; ask the author "Is this an amendment?" before drafting? Reply yes to apply all of these',
    );
    // Nothing is applied: no input section, no condition, no structuring question.
    expect(first.skill.sections.map((section) => [section.name, section.metadata ?? null])).toEqual([
      ["Release results", null],
      ["Sterility", null],
    ]);
    expect(first.skill.structuring_questions).toEqual([]);
    // A proposal is not drift: no unconfirmed_change for it.
    const conduct = logged.map((line) => JSON.parse(line)).find((line) => line.at === "skill-sessions/chat.runUserTurn");
    expect(conduct.reasons).not.toContain("unconfirmed_change");
  });

  it("on a short yes, adds the input sections before the first evidence section, sets the waiting condition, appends the question and says so", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify(declares));
    const first = await turn(settled(), MESSAGE);
    genai.script(JSON.stringify({ assistant_message: "Done." }));
    const second = await turn(first.skill, "yes");
    expect(second.skill.sections.map((section) => [section.name, section.metadata ?? null])).toEqual([
      ["Batch number", { kind: "input", input_key: "batch_number", question: "Which batch is this summary for?" }],
      ["Product type", { kind: "input", input_key: "product_type", question: "Is the product sterile or non-sterile?" }],
      ["Release results", null],
      ["Sterility", { applies_when: { field: "product-type", one_of: ["Sterile"] } }],
    ]);
    expect(second.skill.structuring_questions).toEqual(["Is this an amendment?"]);
    expect(second.assistantMessage).toContain('I added the input section "Batch number" before "Release results".');
    expect(second.assistantMessage).toContain('I added the input section "Product type" before "Release results".');
    expect(statusesOf(second.messages)).toEqual(["accepted", "accepted", "accepted", "accepted"]);
  });

  it("puts a new input section after the section its declaration names, and before the first evidence section when that section is not there", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(
      JSON.stringify({
        assistant_message: "I will ask for the batch number and the site.",
        input_declarations: [
          { section: "Batch number", input_key: "batch_number", question: "Which batch is this summary for?", after: "Release results" },
          { section: "Site", input_key: "site", question: "Which site made it?", after: "No such section" },
        ],
      }),
    );
    const first = await turn(settled(), "ask the author for the batch number after the release results, and for the site");
    expect(first.messages.at(-1)?.pending_confirmations?.map((change) => [change.section, change.after ?? null])).toEqual([
      ["Batch number", "Release results"],
      ["Site", "No such section"],
    ]);
    genai.script(JSON.stringify({ assistant_message: "Done." }));
    const second = await turn(first.skill, "yes");
    expect(second.skill.sections.map((section) => section.name)).toEqual(["Site", "Release results", "Batch number", "Sterility"]);
    expect(second.assistantMessage).toContain('I added the input section "Batch number" before "Sterility".');
  });

  it("accepts one proposal by id: that one is applied, the others stay open for their own card", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify(declares));
    const first = await turn(settled(), MESSAGE);
    const pending = first.messages.at(-1)?.pending_confirmations ?? [];
    genai.script(JSON.stringify({ assistant_message: "Added the question." }));
    const chosen = pending.find((change) => change.field === "structuring_question")!.id;
    const second = await turn(first.skill, "", { accept: [chosen] });
    expect(second.skill.structuring_questions).toEqual(["Is this an amendment?"]);
    expect(second.skill.sections.some((section) => section.metadata?.kind === "input")).toBe(false);
    expect(second.messages.at(-2)).toMatchObject({ role: "user", text: 'Accepted: ask the author "Is this an amendment?" before drafting.' });
    expect(statusesOf(second.messages)).toEqual(["open", "open", "open", "accepted"]);
  });

  it("answers only what each card names, across later replies, until a typed message lapses what is left", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify(declares));
    const first = await turn(settled(), MESSAGE);
    const pending = first.messages.at(-1)?.pending_confirmations ?? [];
    expect(pending.length).toBeGreaterThanOrEqual(3);
    const [one, two, ...rest] = pending.map((change) => change.id);

    genai.script(JSON.stringify({ assistant_message: "Noted." }));
    const second = await turn(first.skill, "", { accept: [one] });
    expect(statusesOf(second.messages)?.slice(0, 2)).toEqual(["accepted", "open"]);

    // The next card answers an entry of the earlier reply: only card answers came between, so it is still open.
    genai.script(JSON.stringify({ assistant_message: "Left it out." }));
    const third = await turn(second.skill, "", { decline: [two] });
    expect(third.messages.at(-2)).toMatchObject({ role: "user", kind: "answer" });
    expect(third.messages.at(-2)?.text.startsWith("Declined: ")).toBe(true);
    expect(statusesOf(third.messages)?.slice(0, 2)).toEqual(["accepted", "declined"]);
    expect(new Set(statusesOf(third.messages)?.slice(2))).toEqual(new Set(["open"]));

    // A typed message answers something else: what is left lapses, and no card can answer it any more.
    genai.script(JSON.stringify({ assistant_message: "Sure." }));
    const fourth = await turn(third.skill, "Use a formal tone.");
    expect(statusesOf(fourth.messages)).toEqual(["accepted", "declined", ...rest.map(() => "lapsed")]);
    await expect(turn(fourth.skill, "", { decline: [rest[0]] })).rejects.toMatchObject({ status: 409, code: "proposal_not_open" });
  });

  it("refuses an id both accepted and declined in one request, naming it", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify(declares));
    const first = await turn(settled(), MESSAGE);
    const id = first.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    await expect(turn(first.skill, "", { accept: [id], decline: [id] })).rejects.toMatchObject({ status: 422, code: "bad_request", message: expect.stringContaining(id) });
  });

  it("gives a decline-only card the fixed reply when the assistant fails, and a retry with the same ids its reply instead of a refusal", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify(declares));
    const first = await turn(settled(), MESSAGE);
    const id = first.messages.at(-1)?.pending_confirmations?.[0].id ?? "";
    genai.script(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = await turn(first.skill, "", { decline: [id] });
    warn.mockRestore();
    errorSpy.mockRestore();
    expect(failed.live).toBe(false);
    expect(failed.assistantMessage).toMatch(/^I applied what you decided\. Declined: [^\n]*[^.]\. The assistant is unavailable right now/);
    expect(failed.assistantMessage).not.toContain("..");

    // The same answer sent again as a retry, its line already saved: settled as it stands, not refused, not saved twice.
    const saved = failed.messages.filter((message) => message.role === "user").length;
    const withoutReply = failed.messages.slice(0, -1);
    await deps.skills.append(failed.skill, withoutReply, { writeKind: "chat", createdBy: "" });
    genai.script(JSON.stringify({ assistant_message: "Left it out." }));
    const retried = await turnOf(deps)(failed.skill, "", { decline: [id], retry: true });
    expect(retried.messages.filter((message) => message.role === "user")).toHaveLength(saved);
    expect(retried.messages.at(-1)).toMatchObject({ role: "assistant", text: expect.stringContaining("Left it out.") });
  });

  it("makes a saved section an input section through the metadata checks, and leaves one whose settings are wrong unadded, saying why", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    const record = settled({
      sections: [
        { name: "Lot number", content: "**Expectation:** The lot.", metadata: { source_mapping: [{ source: "Batch record" }] } },
        { name: "Release results", content: "**Expectation:** The release results." },
      ],
    });
    genai.script(
      JSON.stringify({
        assistant_message: "I will ask for the lot and the site.",
        input_declarations: [
          { section: "Lot number", input_key: "lot_number", question: "Which lot is this?" },
          { section: "Site", input_key: "site", question: "Which site made it?", applies_when: { field: "release-results", one_of: ["Pass"] } },
        ],
      }),
    );
    const first = await turn(record, "ask the author for the lot number and the site");
    expect(first.messages.at(-1)?.pending_confirmations?.[0]).toMatchObject({ field: "input_section", section: "Lot number", from: "evidence", to: "lot_number" });
    expect(first.assistantMessage).toContain('make the section "Lot number" an input that asks the author "Which lot is this?"');
    genai.script(JSON.stringify({ assistant_message: "Done." }));
    const second = await turn(first.skill, "yes");
    // The evidence-only source_mapping goes: an input section that kept it would be declared wrongly.
    expect(second.skill.sections[0]).toMatchObject({ name: "Lot number", metadata: { kind: "input", input_key: "lot_number", question: "Which lot is this?" } });
    expect(second.skill.sections[0].metadata).not.toHaveProperty("source_mapping");
    // The new Site section would go before Release results, which its own condition names: refused, not added.
    expect(second.skill.sections.map((section) => section.name)).toEqual(["Lot number", "Release results"]);
    expect(second.assistantMessage).toContain('I did not add the input section "Site": Site: applies_when.field names a section that comes after this one.');
  });

  it("never holds a structuring question the skill already asks, nor one twice, and never stores a duplicate", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(
      JSON.stringify({
        assistant_message: "Two questions for the author.",
        structuring_questions: ["Is this an amendment?", "  is this an AMENDMENT? ", "Which market is it for?", "Which market is it for?"],
        input_declarations: [{ section: "", input_key: "", question: "Is there a deviation to report?" }],
      }),
    );
    const first = await turn(settled({ structuring_questions: ["Is this an amendment?"] }), "ask whether it is an amendment, which market it is for, and about deviations");
    expect(first.messages.at(-1)?.pending_confirmations?.map((change) => [change.field, change.to])).toEqual([
      ["structuring_question", "Which market is it for?"],
      ["structuring_question", "Is there a deviation to report?"],
    ]);
    genai.script(JSON.stringify({ assistant_message: "Added." }));
    const second = await turn(first.skill, "yes");
    expect(second.skill.structuring_questions).toEqual(["Is this an amendment?", "Which market is it for?", "Is there a deviation to report?"]);

    // Proposed again on a later turn: nothing to confirm, nothing added.
    genai.script(JSON.stringify({ assistant_message: "Noted.", structuring_questions: ["Which market is it for?"] }));
    const third = await turn(second.skill, "the market question stays");
    expect(third.messages.at(-1)?.pending_confirmations).toBeUndefined();
    expect(third.skill.structuring_questions).toEqual(["Is this an amendment?", "Which market is it for?", "Is there a deviation to report?"]);
  });

  it("keeps the declared section's own settings out of a turn that also lists it, until the colleague says yes", async () => {
    const { deps, genai } = makeTestDeps();
    genai.script(
      JSON.stringify({
        assistant_message: "Added the batch number.",
        input_declarations: [{ section: "Batch number", input_key: "batch_number", question: "Which batch?" }],
        sections: [{ name: "Batch number", content: "**Expectation:** The batch.", metadata: { kind: "input", input_key: "batch_number" } }],
      }),
    );
    const first = await turnOf(deps)(settled(), "ask the author for the batch number");
    expect(first.skill.sections.find((section) => section.name === "Batch number")?.metadata ?? null).toBeNull();
    expect(first.messages.at(-1)?.pending_confirmations?.map((change) => change.field)).toEqual(["input_section"]);
  });

  it("makes author_inputs a proposal naming the held prompts while the latest reply holds them, settled once accepted", async () => {
    const { deps, genai } = makeTestDeps();
    const turn = turnOf(deps);
    genai.script(JSON.stringify(declares));
    const first = await turn(settled(), MESSAGE);
    const held = intakeOf(first.skill, first.messages).items.find((item) => item.id === "author_inputs")!;
    expect(held).toMatchObject({ status: "proposed", proposable: true });
    expect(held.proposal?.value).toBe("Which batch is this summary for?, Is the product sterile or non-sterile?, Is this an amendment?");
    expect(held.question).toContain("Shall the skill ask the author for these before drafting?");
    genai.script(JSON.stringify({ assistant_message: "Done." }));
    const second = await turn(first.skill, "yes");
    const settledItem = intakeOf(second.skill, second.messages).items.find((item) => item.id === "author_inputs")!;
    expect(settledItem).toMatchObject({ status: "satisfied", proposable: false, value_summary: "asks the author for batch_number, product_type" });
    expect(structuredSkillState(second.skill, second.messages).structuring_questions).toEqual(["Is this an amendment?"]);
  });

  it("tells the Builder to propose prompts and conditions whenever the colleague describes them", () => {
    expect(TURN_FORMAT).toContain("Propose one whenever the");
    expect(TURN_FORMAT).toContain("the condition is held with the declaration and applied after it");
    expect(TURN_FORMAT).toContain("Propose them whenever the colleague describes one");
    expect(TURN_FORMAT).not.toContain("do not also add them to sections");
  });
});
