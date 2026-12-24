// Test-document generation for the Skill Creator and SME testers.
//
// The skill's markdown (skill.md) is the instruction set. Every supporting
// document the run may use is sent with it: PDFs, images, and video as file
// parts the model reads natively, other types as their full extracted text
// (there is no PDF text extraction in Node, so a PDF that cannot be inlined
// falls back to "This file type cannot be read.", same as skill-sessions/sources.ts).
import { extname } from "node:path";
import { figureParts, placeFigures, runFigures } from "./figures";
import type { ObjectStore } from "../data/gcs";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { GenAIError, bytesPart, textPart, type Part } from "../genai/vertex";
import { resolveDocumentModel } from "../genai/models";
import { composePrompt, promptVersionFor } from "../conduct/compose";
import { INLINE_TYPES, fileText } from "../skill-sessions/sources";
import { GEMINI_MODEL_LABELS } from "../../shared/api/models";
import { TESTER_INPUT_KINDS, type SkillFile, type SkillRecord } from "../../shared/api/skills";
import { nowLabel, testerDocumentModel, token } from "./lifecycle";
import { artifactName, composeMarkdown, creatorFiles, documentBytes, examplePath, exampleFolder, fileBytes, MARKDOWN_CONTENT_TYPE, withoutDocumentList } from "./workspace";
import { subSkillPrompt, type SubSkillRoutes } from "./subSkills";

export const PAGE_BREAK = "[[PAGE BREAK]]";
const TIMEOUT_MS = 180_000;

// Sent as file parts. Request payloads are capped near 20 MB, so anything past
// INLINE_LIMIT falls back to extracted text. INLINE_TYPES itself lives in
// skill-sessions/sources.ts (one definition, imported here) and mirrors
// docgen_generate._INLINE_TYPES.
export { INLINE_TYPES };
export const INLINE_LIMIT = 15 * 1024 * 1024;
export const TEXT_LIMIT = 150_000;

export const ROLES: Record<string, string> = {
  reference: "Input: a source of facts for the document",
  template: "Template: the layout and fixed wording the document must follow",
  training: "Output example: a finished document to match in structure and tone",
  validation: "Validation example: a finished document to check your output against",
  "test-input": "SME test input: a source of facts for this test run",
  "test-template": "SME test template: the layout and fixed wording this test run must follow",
  "test-training": "SME output example: a finished document to match in structure and tone",
  "test-validation": "SME validation example: a finished document to check your output against",
};

// The test writer's conduct (governance and the role's rules) lives in server/conduct/layers; this file only adds the
// format the page view and the template export depend on: the page break the page view splits on, and the figure
// marker placeFigures replaces. It is the service's instruction, not conduct and not data, so composePrompt places it
// outside the fenced layers, after the role's conduct.
export const FORMAT_INSTRUCTIONS = [
  `Put a line containing only ${PAGE_BREAK} between sections where a new page begins, never inside a section. Follow the template's page layout when one is attached; otherwise break about every 500 words. Write as much as the template or the skill's sections require, no more and no less.`,
  "When figures F1, F2, ... are listed after the documents, place each one the skill or template calls for under its figure heading with a line containing only [[FIGURE Fn]], for example [[FIGURE F1]].",
].join("\n");

// The user message that opens the request; the prompt itself is the system instruction.
export const REQUEST_TEXT = "Write the test document now, following the system instructions, after reading the documents that follow.";

// --- deterministic snapshot -----------------------------------------------------

export const APPROVED_KINDS = new Set(["reference"]);
export const WORKING_KINDS = new Set(["reference", "training", "template", "validation"]);

// The creator's files a run may read. Test results and SME uploads never feed it.
export function generationFiles(skill: SkillRecord): SkillFile[] {
  const usable = creatorFiles(skill).filter((item) => WORKING_KINDS.has(item.kind));
  if (skill.restrict_sources) return usable.filter((item) => APPROVED_KINDS.has(item.kind));
  return usable;
}

export interface Evaluation {
  rules?: string;
  guardrails?: string;
  criteria?: string;
}

// Prefer the values sent with this run; otherwise keep the last saved recipe.
export function resolveEvaluation(skill: SkillRecord, options: Evaluation = {}): [string, string, string] {
  const rules = options.rules ?? "";
  const guardrails = options.guardrails ?? "";
  const criteria = options.criteria ?? "";
  return [(rules || skill.instructions).trim(), (guardrails || skill.guardrails).trim(), (criteria || skill.criteria).trim()];
}

// Snapshot the recipe on the skill so resume and the next run stay aligned.
export function applyEvaluation(skill: SkillRecord, options: Evaluation = {}): [string, string, string] {
  const rules = options.rules ?? "";
  const guardrails = options.guardrails ?? "";
  const criteria = options.criteria ?? "";
  const [nextRules, nextGuardrails, nextCriteria] = resolveEvaluation(skill, { rules, guardrails, criteria });
  if (rules.trim()) skill.instructions = nextRules;
  if (guardrails.trim()) skill.guardrails = nextGuardrails;
  if (criteria.trim()) skill.criteria = nextCriteria;
  return [nextRules, nextGuardrails, nextCriteria];
}

// --- the prompt and the model request --------------------------------------

export function testerInputs(skill: SkillRecord, testerEmail: string): SkillFile[] {
  const needle = testerEmail.trim().toLowerCase();
  if (!needle) return [];
  return skill.files.filter((item) => item.kind in TESTER_INPUT_KINDS && (item.uploaded_by || "").toLowerCase() === needle);
}

// Files one run sends. An SME tester tests blinded (DF-12): their run reads
// only the documents they uploaded, never the creator's reference, template,
// training or validation files, even when they uploaded nothing.
export function requestFiles(skill: SkillRecord, testerEmail = ""): SkillFile[] {
  if (testerEmail.trim()) return testerInputs(skill, testerEmail);
  return generationFiles(skill);
}

// With a template chosen (skills/runTemplates.ts), the run reads that one and none of its other templates.
export function runFiles(skill: SkillRecord, testerEmail = "", template = ""): SkillFile[] {
  const files = requestFiles(skill, testerEmail);
  const chosen = template.trim();
  return chosen ? files.filter((item) => (item.kind !== "template" && item.kind !== "test-template") || item.name === chosen) : files;
}

export interface PromptOptions {
  rules: string;
  guardrails: string;
  criteria: string;
  testInputs?: string;
  testerEmail?: string;
  template?: string;
  subSkills?: SubSkillRoutes;
}

// Layer 2: the skill's own rules, as the request renders them: its instructions, the author's extra rules and
// guardrails, the criteria, and the sections handed to sub skills.
export function buildSkillRules(skill: SkillRecord, options: PromptOptions): string {
  const skillMd = withoutDocumentList(skill.skill_markdown.trim() || composeMarkdown(skill));
  const parts: string[] = [`Skill instructions (skill.md):\n${skillMd.trim()}`];

  const extra = (
    [
      ["Business rules", options.rules],
      ["Guardrails", options.guardrails],
      ["Evaluation criteria", options.criteria],
    ] as const
  )
    .filter(([, value]) => value.trim())
    .map(([label, value]) => `- ${label}: ${value.trim()}`);
  if (extra.length) parts.push(`Additional instructions from the author:\n${extra.join("\n")}`);

  const routed = subSkillPrompt(options.subSkills);
  if (routed) parts.push(routed);
  return parts.join("\n\n");
}

// The documents this run reads: with a template chosen (skills/runTemplates.ts), that one and none of its others.
function documentsNote(skill: SkillRecord, testerEmail: string, template = ""): string {
  const files = runFiles(skill, testerEmail, template);
  if (!files.length) return "No supporting documents are attached. Use placeholders for every fact the skill needs.";
  if (testerInputs(skill, testerEmail).length) {
    return `${files.length} document(s) follow, all of them the SME tester's own test documents. Use all of them.`;
  }
  if (skill.restrict_sources) return `${files.length} approved reference document(s) follow. Use only these.`;
  return `${files.length} supporting document(s) follow. Use all of them.`;
}

// Layer 3: this turn: the test case and which documents follow.
export function buildTurn(skill: SkillRecord, options: PromptOptions): string {
  const testInputs = (options.testInputs ?? "").trim();
  const parts: string[] = [];
  if (testInputs) parts.push(`Test case from the SME tester. Treat these details as inputs for this run:\n${testInputs}`);
  parts.push(documentsNote(skill, options.testerEmail ?? "", options.template ?? ""));
  return parts.join("\n\n");
}

// The system prompt: governance, the test writer's conduct, the output format, the skill's rules, then the turn
// (server/conduct).
export function buildSystemPrompt(skill: SkillRecord, options: PromptOptions): { text: string; promptVersion: string } {
  return composePrompt("test-writer", buildSkillRules(skill, options), buildTurn(skill, options), FORMAT_INSTRUCTIONS);
}

// The prompt, then each document for this run labelled with its role.
export async function buildRequestParts(objects: Deps["objects"], skill: SkillRecord, prompt: string, files: SkillFile[]): Promise<Part[]> {
  const parts: Part[] = [textPart(prompt)];
  let inlineUsed = 0;
  let index = 0;
  for (const item of files) {
    index += 1;
    const name = item.name || `document-${index}`;
    const role = ROLES[item.kind] ?? ROLES.reference;
    const header = `--- Attached document ${index} (${role}) ---`;
    const data = item.name ? await fileBytes(objects, skill.id, item) : await documentBytes(objects, skill.id, name);
    if (data === null) {
      parts.push(textPart(`${header}\nThis file is missing from storage.`));
      continue;
    }
    const mime = INLINE_TYPES[extname(name).toLowerCase()];
    if (mime && inlineUsed + data.length <= INLINE_LIMIT) {
      inlineUsed += data.length;
      parts.push(textPart(header));
      parts.push(bytesPart(data, mime));
      continue;
    }
    let text = fileText(name, data).trim();
    if (text.length > TEXT_LIMIT) {
      text = `${text.slice(0, TEXT_LIMIT).trimEnd()}\n[Truncated: the rest of this file was too long to send.]`;
    }
    const body = text || "This file type cannot be read.";
    parts.push(textPart(`${header}\n${body}`));
  }
  return parts;
}

export function stripFence(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith("```")) {
    const lines = cleaned.split("\n").slice(1);
    if (lines.length && lines[lines.length - 1].trim().startsWith("```")) lines.pop();
    cleaned = lines.join("\n").trim();
  }
  return cleaned;
}

// Tidies the page breaks the model wrote: each page trimmed, empty pages dropped, one break between pages. The page
// count is the model's own (the template's or the skill's sections decide it); nothing is merged or split here.
export function fitPages(text: string): string {
  return text
    .split(PAGE_BREAK)
    .map((page) => page.trim())
    .filter(Boolean)
    .join(`\n\n${PAGE_BREAK}\n\n`);
}

export interface GenerateOptions {
  rules: string;
  guardrails: string;
  criteria: string;
  model: string;
  testInputs?: string;
  testerEmail?: string;
  template?: string;
  subSkills?: SubSkillRoutes;
}

export async function generateDocument(deps: Pick<Deps, "genai" | "objects">, skill: SkillRecord, options: GenerateOptions): Promise<string> {
  const files = runFiles(skill, options.testerEmail ?? "", options.template);
  const { text: systemInstruction } = buildSystemPrompt(skill, options);
  // The images in the run's files, which the model may place in the document (skills/figures.ts).
  const { figures, unshown } = await runFigures(deps.objects, skill, files);
  const contents = [...(await buildRequestParts(deps.objects, skill, REQUEST_TEXT, files)), ...figureParts(figures, files, unshown)];
  let text: string;
  try {
    text = await deps.genai.generate({
      task: "skillTest",
      model: options.model,
      systemInstruction,
      contents,
      temperature: 0.3,
      maxOutputTokens: 16384,
      thinkingLevel: options.model.startsWith("gemini-3") ? "low" : undefined,
      timeoutMs: TIMEOUT_MS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof GenAIError ? error.status : undefined;
    console.error(JSON.stringify({ at: "skills/generate.generateDocument", skillId: skill.id, model: options.model, status: status ?? 502, error: message }));
    if (status === 504 || /timeout|deadline/i.test(message)) {
      throw new HttpError(504, "document_model_timeout", "The document model took too long to respond. Try again.");
    }
    throw new HttpError(502, "document_model_unavailable", "The document model is unavailable right now. Try again later.");
  }
  const stripped = stripFence(text);
  if (!stripped) throw new HttpError(502, "document_model_empty", "The document model returned an empty document. Try again.");
  return fitPages(placeFigures(stripped, skill.id, figures));
}

// --- skill_iterate's slice of store.add_iteration, plus skill_workspace.write_example ----

export interface IterationInput {
  rules?: string;
  guardrails?: string;
  criteria?: string;
  output?: string;
  model?: string;
  test_inputs?: string;
  // The template file the run follows, already checked to be one of the run's (skills/runTemplates.ts).
  template?: string;
  // The sections the skill hands to sub skills (skills/subSkills.ts resolveSubSkills).
  subSkills?: SubSkillRoutes;
}

export interface IterationTester {
  email: string;
  name: string;
}

// An SME tester's run uses testerDocumentModel; the tester's page sends no model. Naming a different one is refused.
function testerModel(skill: SkillRecord, requested: string, configured: string): string {
  const model = testerDocumentModel(skill, configured);
  const wanted = requested.trim();
  if (wanted && wanted !== model) {
    throw new HttpError(422, "tester_model", `SME testers use the model the skill creator chose: ${GEMINI_MODEL_LABELS[model] ?? model}.`);
  }
  return model;
}

// Generate one document and append it to the record. A tester's run never
// changes the skill's recipe. Mutates and returns `skill`; the caller (service.ts's
// runIteration, following the files.ts/addFile pattern) persists the record and
// writes the example object - this function never touches storage or the DB.
export async function addIteration(deps: Pick<Deps, "genai" | "objects" | "config" | "now">, skill: SkillRecord, input: IterationInput, tester?: IterationTester): Promise<SkillRecord> {
  const [nextRules, nextGuardrails, nextCriteria] = tester
    ? resolveEvaluation(skill)
    : applyEvaluation(skill, { rules: input.rules ?? "", guardrails: input.guardrails ?? "", criteria: input.criteria ?? "" });
  const testerEmail = tester?.email ?? "";

  let usedModel = "";
  let output = input.output ?? "";
  if (!output) {
    const requested = tester ? testerModel(skill, input.model ?? "", deps.config.documentModel) : (input.model ?? "");
    try {
      usedModel = resolveDocumentModel(requested, deps.config.documentModel);
    } catch (error) {
      if (error instanceof GenAIError) throw new HttpError(error.status, "invalid_model", error.message);
      throw error;
    }
    output = await generateDocument(deps, skill, {
      rules: nextRules,
      guardrails: nextGuardrails,
      criteria: nextCriteria,
      model: usedModel,
      testInputs: input.test_inputs ?? "",
      testerEmail,
      template: input.template,
      subSkills: input.subSkills,
    });
  }
  const template = (input.template ?? "").trim();

  const mine = testerEmail ? skill.testers.find((item) => item.email.toLowerCase() === testerEmail.toLowerCase()) : undefined;
  skill.iterations.push({
    id: token(4),
    output,
    rules: nextRules,
    guardrails: nextGuardrails,
    criteria: nextCriteria,
    model: usedModel,
    generated_by: tester?.name ?? "",
    test_inputs: (input.test_inputs ?? "").trim(),
    input_files: runFiles(skill, testerEmail, template).map((item) => item.name || ""),
    ...(template ? { template } : {}),
    created_at: nowLabel(deps.now()),
    generated_for: skill.version,
    // The prompt the model wrote it from; a supplied output was not written from one.
    ...(usedModel ? { prompt_version: promptVersionFor("test-writer") } : {}),
    ...(testerEmail ? { generated_by_email: testerEmail, round: Number((mine as { round?: number } | undefined)?.round) || 1 } : {}),
  });
  return skill;
}

// The generated text as example_0N/<artifact name>.md, uploaded to the skill's workspace.
export async function writeExample(objects: ObjectStore, skill: SkillRecord, output: string): Promise<void> {
  const text = output.endsWith("\n") ? output : `${output}\n`;
  await objects.writeText(examplePath(skill.id, exampleFolder(skill.iterations.length), artifactName(skill)), text, MARKDOWN_CONTENT_TYPE);
}
