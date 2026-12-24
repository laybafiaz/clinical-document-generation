// The offline demo model: answers the app's model calls with no API key and no network, so every flow can be tried
// end to end. It is deterministic and honest about what it is (its replies say "demo mode"). It is used only when
// neither a Google Cloud project nor GEMINI_API_KEY is configured (server/deps.ts getDeps).
//
//   builder     drafts a skill from the colleague's description: a preset for the document types the bundled sample
//               sources cover, or the sections they list, each wired to the bundled sources it can draw on
//   preRun      no extra questions beyond the skill's declared ones
//   skillTest   a test document: each section drafted from the best-matching passages of the run's files and the
//               bundled sources, with the source cited under it
//   assistant,
//   fromExamples  declined (GenAIError 502), so the app's own offline fallbacks answer
import { bestPassages, type SourceText } from "../../lib/demoText";
import { listSources } from "../../lib/sources";
import { GenAIError, type GenAI, type GenerateRequest } from "./vertex";

interface SectionPlan {
  name: string;
  expectation: string;
  sources: string[];
}

interface Preset {
  match: RegExp;
  name: string;
  documentType: string;
  description: string;
  sections: SectionPlan[];
}

const IF_MISSING = "Omit the claim and flag the section for the author. Never infer or estimate a value.";

const PRESETS: Preset[] = [
  {
    match: /\b(medical inquiry|inquiry|response letter|scientific response|srd|unsolicited)\b/i,
    name: "Scientific Response Document",
    documentType: "Scientific Response Document",
    description: "Writes a non-promotional scientific response to an unsolicited medical inquiry.",
    sections: [
      { name: "Clinical Question", expectation: "Restate the requester's question in neutral terms.", sources: ["inquiry"] },
      { name: "Background", expectation: "Summarize the product's mechanism and the study design relevant to the question.", sources: ["protocol", "ib"] },
      { name: "Efficacy Evidence", expectation: "Report the efficacy results that answer the question, with confidence intervals as stated.", sources: ["csr"] },
      { name: "Safety Profile", expectation: "Summarize the most common adverse events and risks of special interest.", sources: ["csr", "ib"] },
      { name: "Summary", expectation: "Close with a short, balanced summary of the evidence. No promotional language.", sources: ["csr"] },
    ],
  },
  {
    match: /\b(csr|clinical study report|study report|synopsis|efficacy|oncology|trial results?)\b/i,
    name: "Clinical Study Report Synopsis",
    documentType: "Clinical Study Report Synopsis",
    description: "Writes the synopsis of a clinical study report from the protocol and the study's results.",
    sections: [
      { name: "Study Title and Design", expectation: "State the study title, phase, design and treatment as the protocol gives them.", sources: ["protocol"] },
      { name: "Objectives and Endpoints", expectation: "List the primary and key secondary objectives with their endpoints.", sources: ["protocol"] },
      { name: "Study Population", expectation: "Describe the key inclusion criteria and the analysis populations with their sizes.", sources: ["protocol", "csr"] },
      { name: "Efficacy Results", expectation: "Report the primary endpoint and key secondary efficacy results exactly as stated, with confidence intervals.", sources: ["csr"] },
      { name: "Safety Results", expectation: "Summarize the overall safety profile and the most common adverse events.", sources: ["csr"] },
      { name: "Conclusions", expectation: "State the conclusions the study report draws. Add none of your own.", sources: ["csr"] },
    ],
  },
  {
    match: /\b(investigator.?s? brochure|\bib\b|pharmacology|mechanism|pharmacokinetic|nonclinical)\b/i,
    name: "Investigator's Brochure Summary",
    documentType: "Investigator's Brochure Summary",
    description: "Summarizes the pharmacology, pharmacokinetics and safety sections of an investigator's brochure.",
    sections: [
      { name: "Mechanism of Action", expectation: "Describe the mechanism of action as the brochure states it.", sources: ["ib"] },
      { name: "Nonclinical Pharmacology", expectation: "Summarize the nonclinical pharmacology findings.", sources: ["ib"] },
      { name: "Clinical Pharmacokinetics", expectation: "Report the key pharmacokinetic parameters exactly as stated.", sources: ["ib"] },
      { name: "Safety Experience", expectation: "Summarize the pooled safety experience and the risks of special interest.", sources: ["ib"] },
    ],
  },
  {
    match: /\b(quality|cmc|pqs|stability|leachable|manufactur|vancomycin|nda)\b/i,
    name: "Product Quality Summary",
    documentType: "Product Quality Summary",
    description: "Summarizes the product quality (CMC) review of a marketing application.",
    sections: [
      { name: "Product Identification", expectation: "State the application number, applicant, dosage form, strength and route exactly as the review gives them.", sources: ["quality-review"] },
      { name: "Regulatory History", expectation: "Summarize the submission history, any Complete Response and its deficiency, the resubmission and the current action.", sources: ["quality-review"] },
      { name: "Container Closure and Leachables", expectation: "Summarize the leachables assessment and the review team's conclusion on adequacy.", sources: ["quality-review"] },
      { name: "Stability", expectation: "Summarize the stability data and any change to the retest period, with conditions as stated.", sources: ["quality-review"] },
      { name: "Quality Recommendation", expectation: "State the quality recommendation and its basis, quoting the recommendation term used.", sources: ["quality-review"] },
    ],
  },
  {
    match: /\b(label|labeling|labelling|biosimilar|prescribing information)\b/i,
    name: "Biosimilar Labeling Review",
    documentType: "Labeling Review",
    description: "Checks product labeling against the FDA guidance for biosimilar products.",
    sections: [
      { name: "Applicable Guidance", expectation: "Name the guidance that applies and what it covers.", sources: ["biosimilar-guidance"] },
      { name: "Product Naming", expectation: "State when the biosimilar product name, the reference product name or the core name is recommended.", sources: ["biosimilar-guidance"] },
      { name: "Clinical Studies Section", expectation: "Summarize what the guidance says about presenting clinical study data.", sources: ["biosimilar-guidance"] },
    ],
  },
];

// Which bundled source a section most likely draws on, by the words in its name.
const SOURCE_HINTS: [RegExp, string[]][] = [
  [/question|inquiry|request/i, ["inquiry"]],
  [/efficacy|response|result|endpoint data|survival/i, ["csr"]],
  [/safety|adverse|tolerab|risk/i, ["csr", "ib"]],
  [/design|objective|endpoint|population|eligib|inclusion|title|rationale|background/i, ["protocol"]],
  [/mechanism|pharmacolog|pharmacokinetic|nonclinical|dose|dosing/i, ["ib"]],
  [/quality|stability|leachable|container|manufactur|regulatory|cmc|identification/i, ["quality-review"]],
  [/label|naming|biosimilar/i, ["biosimilar-guidance"]],
  [/conclusion|summary|discussion/i, ["csr"]],
];

const DEMO_NOTE = "(Demo mode: replies are simulated offline. Set GEMINI_API_KEY to use a real model.)";

function userText(request: GenerateRequest): string {
  return request.contents
    .map((part) => ("text" in part ? part.text : ""))
    .join("\n")
    .trim();
}

function titleCase(text: string): string {
  return text
    .trim()
    .replace(/^["'“”]+|["'“”.]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/\b([a-z])/g, (letter) => letter.toUpperCase());
}

// Sections the colleague listed: "Sections: A, B and C", or one per line as a numbered or bulleted list.
export function listedSections(text: string): string[] {
  const inline = /sections?\s*(?:are|:|should be|include|including)\s*([^\n]+)/i.exec(text);
  if (inline) {
    const names = inline[1]
      .split(/\.\s|;|,|\band\b/i)
      .map((name) => name.replace(/\.$/, "").trim())
      .filter((name) => name && name.length <= 60 && !/\b(use|using|from|source)\b/i.test(name));
    if (names.length >= 2) return names.map(titleCase);
  }
  const lines = text
    .split("\n")
    .map((line) => /^\s*(?:\d+[.)]|[-*•])\s+(.{2,60})$/.exec(line)?.[1])
    .filter((name): name is string => Boolean(name));
  return lines.length >= 2 ? lines.map(titleCase) : [];
}

function sourcesForName(name: string, fallback: string[]): string[] {
  for (const [pattern, ids] of SOURCE_HINTS) if (pattern.test(name)) return ids;
  return fallback;
}

function sectionContent(section: SectionPlan): string {
  return [`**Expectation:** ${section.expectation}`, `**Sources:** ${section.sources.join(", ")}`, `**If missing:** ${IF_MISSING}`].join("\n");
}

function baseTurn() {
  return {
    skill_markdown: "",
    name: "",
    department: "",
    description: "",
    instructions: "",
    skill_type: "",
    document_type: "",
    sections: [] as { name: string; content: string }[],
    removed: [] as string[],
    verbatim_text: "",
    guardrails: "",
    criteria: "",
    do_not_use: "",
    missing_fields: [] as string[],
    file_roles: [],
    build_from_examples: false,
    intake_delta: [],
    asks: [],
    suggestions: [],
    pending_confirmations: [],
    input_declarations: [],
    structuring_questions: [],
  };
}

function draftTurn(text: string) {
  const preset = PRESETS.find((candidate) => candidate.match.test(text));
  const listed = listedSections(text);
  const fallbackSources = preset ? [...new Set(preset.sections.flatMap((section) => section.sources))] : ["protocol", "csr", "ib"];
  const sections: SectionPlan[] = listed.length
    ? listed.map((name) => {
        const known = preset?.sections.find((section) => section.name.toLowerCase() === name.toLowerCase());
        return known ?? { name, expectation: `Write the ${name.toLowerCase()} from the sources, citing each statement.`, sources: sourcesForName(name, fallbackSources) };
      })
    : (preset?.sections ?? PRESETS[1].sections);
  const name = preset?.name ?? "Document Skill";
  const used = [...new Set(sections.flatMap((section) => section.sources))];
  return {
    ...baseTurn(),
    assistant_message: [
      `I drafted "${name}" with ${sections.length} sections: ${sections.map((section) => section.name).join(", ")}.`,
      "",
      `Each section draws only on the bundled sample sources: ${used.join(", ")}.`,
      "",
      "Review the outline on the right. You can ask me to add, remove or rename a section. The checklist below the chat shows what the skill still needs before it can go to review.",
      "",
      DEMO_NOTE,
    ].join("\n"),
    name,
    description: preset?.description ?? "Drafts a document section by section from the named sources.",
    document_type: preset?.documentType ?? "",
    instructions:
      "Use only the sources named for each section. Promotional material is not a source. A fact the sources do not state is omitted, not inferred or rounded. Cite the source location for every statement.",
    guardrails: "No promotional language. Never estimate a value the sources do not state.",
    criteria: "Every statement is cited to a named source; numbers match the source exactly.",
    sections: sections.map((section) => ({ name: section.name, content: sectionContent(section) })),
  };
}

export function builderTurn(text: string): Record<string, unknown> {
  const remove = /\b(?:remove|delete|drop)\b(?:\s+the)?\s+["“]?(.+?)["”]?\s+section\b|\b(?:remove|delete|drop)\s+(?:the\s+)?section\s+["“]?([^"”\n.]+)/i.exec(text);
  if (remove) {
    const name = titleCase(remove[1] ?? remove[2]);
    return { ...baseTurn(), assistant_message: `Removed the "${name}" section. ${DEMO_NOTE}`, removed: [name] };
  }
  const add = /\badd\b(?:\s+an?)?(?:\s+new)?\s+(?:section\s+(?:called|named)?\s*["“]?([^"”\n.]+)|["“]?(.+?)["”]?\s+section\b)/i.exec(text);
  if (add) {
    const name = titleCase(add[1] ?? add[2]);
    const section = { name, expectation: `Write the ${name.toLowerCase()} from the sources, citing each statement.`, sources: sourcesForName(name, ["protocol", "csr", "ib"]) };
    return {
      ...baseTurn(),
      assistant_message: `Added a "${name}" section, drawing on ${section.sources.join(", ")}. ${DEMO_NOTE}`,
      sections: [{ name, content: sectionContent(section) }],
    };
  }
  const rename = /\b(?:call it|name it|rename (?:it|the skill) to)\s+["“]?([^"”\n]+?)["”]?\s*\.?$/i.exec(text);
  if (rename) {
    const name = titleCase(rename[1]);
    return { ...baseTurn(), assistant_message: `Renamed the skill to "${name}". ${DEMO_NOTE}`, name };
  }
  const describes = text.length > 30 || PRESETS.some((preset) => preset.match.test(text)) || listedSections(text).length > 0;
  if (describes) return draftTurn(text);
  return {
    ...baseTurn(),
    assistant_message: `Noted. You can ask me to add, remove or rename a section, or work through the checklist below the chat before submitting the skill for review. ${DEMO_NOTE}`,
  };
}

// --- skill test documents ------------------------------------------------------------------------------------------

interface SkillSectionText {
  heading: string;
  expectation: string;
  sources: string[];
}

// The numbered sections of the skill markdown inside the system instruction.
export function skillSections(markdown: string): SkillSectionText[] {
  const out: SkillSectionText[] = [];
  const parts = markdown.replace(/\r/g, "").split(/\n(?=##\s+\d+[.)]?\s)/);
  for (const part of parts) {
    const heading = /^##\s+(\d+[.)]?\s+.+?)(?:\s*\{#[^}]*\})?\s*$/m.exec(part);
    if (!heading) continue;
    const expectation = /\*\*Expectation:\*\*\s*(.+)/.exec(part)?.[1] ?? "";
    const sources = (/\*\*Sources:\*\*\s*(.+)/.exec(part)?.[1] ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    out.push({ heading: heading[1].trim(), expectation, sources });
  }
  return out;
}

export function testDocument(request: GenerateRequest): string {
  const sections = skillSections(request.systemInstruction);
  const bundled = listSources();
  const files: SourceText[] = request.contents
    .map((part, index) => ("text" in part && index > 0 ? { sourceId: `attachment ${index}`, text: part.text } : null))
    .filter((item): item is SourceText => item !== null && item.text.length > 200);
  const title = /^name:\s*(.+)$/m.exec(request.systemInstruction)?.[1]?.trim() ?? "Test document";
  const lines = [`# ${title.replace(/^["']|["']$/g, "")}`, "", "_Demo mode: drafted offline from the cited source passages._", ""];
  for (const section of sections.length ? sections : [{ heading: "1. Summary", expectation: "", sources: [] }]) {
    const named = bundled.filter((source) => section.sources.includes(source.id)).map((source) => ({ sourceId: source.id, text: source.text }));
    const pool = files.length ? [...files, ...named] : named.length ? named : bundled.map((source) => ({ sourceId: source.id, text: source.text }));
    const plain = section.heading.replace(/^\d+[.)]?\s*/, "");
    const found = bestPassages(`${plain} ${plain} ${section.expectation}`, pool, 2);
    lines.push(`## ${section.heading}`, "");
    if (!found.length) {
      lines.push(`[Author to provide: no source covers the ${plain.toLowerCase()}.]`, "");
      continue;
    }
    for (const passage of found) lines.push(passage.text, "", `> Source: ${passage.locator}`, "");
  }
  return lines.join("\n");
}

export class DemoGenAI implements GenAI {
  async generate(request: GenerateRequest): Promise<string> {
    switch (request.task) {
      case "builder":
        return JSON.stringify(builderTurn(userText(request)));
      case "preRun":
        return JSON.stringify({ declared: [], questions: [] });
      case "skillTest":
        return testDocument(request);
      default:
        // The assistant and the build-from-examples path have offline fallbacks of their own.
        throw new GenAIError(502, "demo mode: no model for this request");
    }
  }
}
