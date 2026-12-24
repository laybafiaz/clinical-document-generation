// The Skill Builder's test document written by the document agents: a sample run of the DRAFT skill, with the
// same section plans, kinds, conditions and inputs a published document gets (agents/request.ts
// buildGenerationRequest), its sources the skill's uploaded input files carried as text (inlineSources), and the
// result stored as one unit per section with a page view rendered from them (lib/sampleRun.ts). Each input is
// handled on its own (inputHandling): text as it is, a PDF, a Word file or an Excel workbook read by the agents'
// /extract (skills/extract.ts), an image as a figure, anything else left out and named.
//
// Used only when AGENTS_URL is configured; without it the test document is the model path's one call
// (skills/generate.ts addIteration), unchanged.
//
// Never logged: a file's text, a unit's content, an answer or the tester's test case. Log lines carry identifiers
// and counts only, and a refusal names the file, never what it holds.
import { createHash, randomUUID } from "node:crypto";
import { extname } from "node:path";
import { diffSkills } from "../../lib/skill";
import { changedInputKeys, affectedSections, declaredQuestions, questionsView, withStructuringAnswers, type InputQuestion, type StructuringQuestion } from "../../lib/questions";
import { readOutline } from "../../lib/sectionKinds";
import { NOT_APPLICABLE_NOTE, generateWithAgents, type GenerationStop } from "../documents/agentGeneration";
import { agentsBaseUrl, agentsClient, defaultLog, type AgentsClient, type ExtractFailure, type LogEntry } from "../agents/client";
import {
  LIMITS,
  MAX_BODY_BYTES,
  MAX_INLINE_SOURCES,
  MAX_INLINE_TEXT_CHARS,
  ContractId,
  InlineSource,
  type GenerationRequest,
  type SectionPlanInput,
} from "../agents/contract";
import {
  authorNeeds,
  buildGenerationRequest,
  checkedInputs,
  sampleCaller,
  sampleSources,
  sectionPlans,
  skillOutline,
  uploadLabels,
  type CatalogSource,
} from "../agents/request";
import { EXTRACT_MAX_BYTES, EXTRACT_MEDIA_TYPES, EXTRACT_WARNINGS } from "../agents/contract";
import { authorInstructions } from "../agents/instructions";
import type { ObjectStore } from "../data/gcs";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { canExtractText, fileText } from "../skill-sessions/sources";
import type { Skill, SkillSection as ParsedSection } from "../../lib/types";
import type { User } from "../users/store";
import type { SkillFile, SkillIteration, SkillRecord } from "../../shared/api/skills";
import { cachedExtraction, cutText, extractedFigures, extractedText, extractFile, extractMediaType, scannedPagesShown, type FileExtraction } from "./extract";
import { figuresAppendix, runFigures, sectionFigures, type Found } from "./figures";
import {
  NO_INPUT_NOTES,
  hasInputNotes,
  inputNotice,
  readSampleUnits,
  renderSampleDocument,
  uploadSourceId,
  type SampleInputNotes,
  type SampleStop,
  type SampleUnit,
} from "../../lib/sampleRun";
import { applyEvaluation, requestFiles, resolveEvaluation, type IterationInput, type IterationTester } from "./generate";
import { nowLabel, token } from "./lifecycle";
import { chosenTemplate, runTemplates, templateGuidance } from "./runTemplates";
import { runGuidance } from "../render/templateMapping";
import type { SubSkillRoutes } from "./subSkills";
import { fileBytes, fileStored } from "./workspace";

// --- configuration ----------------------------------------------------------------------------------------------

// The agents' origin when the test document goes to them: AGENTS_URL, or DOCGEN_AGENTS_URL, as the document
// generate route reads it, held to the client's own rule (agents/client.ts agentsBaseUrl): an https origin, or http
// on the loopback interface, with no credentials, path, query or fragment. A value outside it is refused with the
// client's typed 503 agents_unavailable, so a sample's inline text never goes to a misconfigured address. Null when
// neither is set, and the model path runs instead.
export function sampleAgentsUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = (env.AGENTS_URL ?? env.DOCGEN_AGENTS_URL ?? "").trim();
  return raw ? agentsBaseUrl({ AGENTS_URL: raw }) : null;
}

// DECIDED: one test document gets at most this long with the agents, across all its runs, inside the iterations
// route's own 290 s. A run still going at the deadline is stopped, the sections written before it are kept, and
// the creator regenerates the rest (Regenerate selected sections).
export const SAMPLE_BUDGET_MS = 270_000;

// --- the sources ------------------------------------------------------------------------------------------------

// The roles whose files are evidence: the creator's input documents and a tester's own. Templates, output
// examples and validation examples are not evidence and are not sent (there is no field for them in the
// contract); the model path still reads them.
const INPUT_KINDS: ReadonlySet<string> = new Set(["reference", "test-input"]);

// The input files one run reads: the run's files as the model path picks them (a tester reads only their own,
// never the creator's: skills/generate.ts requestFiles), the evidence ones only.
export function sampleInputFiles(skill: SkillRecord, testerEmail = ""): SkillFile[] {
  return requestFiles(skill, testerEmail).filter((item) => INPUT_KINDS.has(item.kind));
}

// The input files a run reads when the person chose some by name: those, in the run's own order. Every name must be
// one of the run's input files, or the run is refused (unknown_input_file) rather than reading another set. No names
// is every input file, as before.
// The input documents a run is told to read: the names it gives, or for a regeneration that gives none its base
// document's choice, less the names the skill no longer has (a file removed since). Those are left out, not refused:
// the person never sent them. A choice none of whose files is left is refused, naming them, rather than read as "all".
//
// A regeneration's base document is held to the caller's own first (requireOwnBase), so nothing of another
// person's document, the names of the files it read included, is looked at for a caller who may not see it.
export function runInputSelection(
  skill: SkillRecord,
  testerEmail: string,
  input: { input_files?: string[]; section_ids?: string[]; base_iteration?: string },
): string[] {
  const base = (input.section_ids ?? []).some((id) => id.trim()) ? requireOwnBase(skill, testerEmail, input.base_iteration) : undefined;
  if ((input.input_files ?? []).length) return [...(input.input_files ?? [])];
  const inherited = base?.input_selection ?? [];
  if (!inherited.length) return [];
  const known = new Set(sampleInputFiles(skill, testerEmail).map((file) => file.name));
  const kept = inherited.filter((name) => known.has(name));
  if (!kept.length) {
    throw new HttpError(409, "input_files_removed", `The input documents that test document read are no longer in the skill: ${inherited.join(", ")}. Run the whole document again.`, { files: inherited });
  }
  return kept;
}

// DECIDED: a regeneration's base document is only the caller's own run: a tester's own, or for the owner a run of
// their own (one no tester made). Every unrequested unit is copied into the new document, so another person's base
// would hand its section text to a viewer the access rules keep it from. Refused as not found, as an unknown id is.
export function requireOwnBase(skill: SkillRecord, testerEmail: string, baseIteration: string | undefined): SkillIteration {
  const base = skill.iterations.find((item) => item.id === (baseIteration ?? "").trim());
  if (!base || !ownRun(base, testerEmail || skill.owner, !testerEmail)) {
    throw new HttpError(404, "base_iteration_not_found", "That test document is not one of yours.");
  }
  return base;
}

export function chosenInputFiles(skill: SkillRecord, testerEmail = "", names: readonly string[] = []): SkillFile[] {
  const files = sampleInputFiles(skill, testerEmail);
  const wanted = new Set(names.map((name) => name.trim()).filter(Boolean));
  if (!wanted.size) return files;
  const known = new Set(files.map((file) => file.name));
  const unknown = [...wanted].filter((name) => !known.has(name));
  if (unknown.length) {
    throw new HttpError(422, "unknown_input_file", "That file is not one of this run's input documents.", { files: unknown });
  }
  return files.filter((file) => wanted.has(file.name));
}

// DECIDED (reverses the whole-run fallback for inputs not readable as text; approved by the product owner): with
// the agents configured every run goes to them, and each input document is handled on its own. Text (.md, .txt and
// the other text types, .pptx) is read here, as before; a PDF, a Word file or an Excel workbook (.xlsx) is read by the
// agents' /extract, a Word file falling back to this server's own reading when /extract fails; an image becomes a
// figure only; anything
// else (a video, an unknown type) is left out of the run and named in the panel's note and the document's. The model
// path stays only for when the agents are not configured.
export type InputHandling = "text" | "extract" | "figure" | "excluded";

const FIGURE_SUFFIXES: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export function inputHandling(name: string): InputHandling {
  if (extractMediaType(name)) return "extract";
  if (FIGURE_SUFFIXES.has(extname(name).toLowerCase())) return "figure";
  return canExtractText(name) ? "text" : "excluded";
}

// What the next run will leave out, by file name, before it runs: the videos and unsupported types, and the PDF,
// Word and Excel files over the 20 MiB /extract takes. The PDFs known to have no text layer are added by the caller from
// the extraction cache (cachedNoTextLayer).
export function sampleExclusions(skill: SkillRecord, testerEmail = ""): { excluded: string[]; tooLarge: string[] } {
  const files = sampleInputFiles(skill, testerEmail);
  return {
    excluded: files.filter((file) => inputHandling(file.name) === "excluded").map((file) => file.name),
    tooLarge: files.filter((file) => inputHandling(file.name) === "extract" && Number(file.size) > EXTRACT_MAX_BYTES).map((file) => file.name),
  };
}

export type ScannedNotes = Pick<SampleInputNotes, "noTextLayer" | "pagesCapped" | "pagesShown">;

// Records a PDF with no text layer in the notes, with how many of its pages are figures when not all are.
function noteScanned(notes: ScannedNotes, name: string, result: Parameters<typeof scannedPagesShown>[0]): void {
  notes.noTextLayer.push(name);
  const shown = scannedPagesShown(result);
  if (shown === null) return;
  notes.pagesCapped.push(name);
  notes.pagesShown.push(String(shown));
}

// The run's PDFs whose cached extraction says they have no text layer, by file name, and those whose pages were
// capped; a file never extracted is not named. Reads the cache only, never a file's bytes.
export async function cachedNoTextLayer(objects: ObjectStore, skill: SkillRecord, testerEmail = ""): Promise<ScannedNotes> {
  const notes: ScannedNotes = { noTextLayer: [], pagesCapped: [], pagesShown: [] };
  for (const file of sampleInputFiles(skill, testerEmail)) {
    if (extractMediaType(file.name) !== "application/pdf") continue;
    const result = await cachedExtraction(objects, skill.id, file);
    if (result?.warnings.includes(EXTRACT_WARNINGS.noTextLayer)) noteScanned(notes, file.name, result);
  }
  return notes;
}

// Every input document of the run is in storage, or a SampleSourceError test_source_missing naming the first that
// is not. Checked before the run chooses the agents or the model path, so a missing file is refused on both rather
// than written up by the model path as a missing-file note in a document saved as if the run succeeded.
export async function requireInputsStored(objects: Deps["objects"], skill: SkillRecord, testerEmail = "", names: readonly string[] = []): Promise<void> {
  for (const file of chosenInputFiles(skill, testerEmail, names)) {
    if (!file.name || !(await fileStored(objects, skill.id, file))) {
      throw new SampleSourceError(422, "test_source_missing", `The input document "${file.name}" is missing from storage. Upload it again.`, file.name);
    }
  }
}

// A refusal about one file: the file's name and the problem, never its text.
export class SampleSourceError extends HttpError {
  constructor(
    status: number,
    code: string,
    message: string,
    public readonly file?: string,
    details?: Record<string, unknown>,
  ) {
    super(status, code, message, { ...(file !== undefined ? { file } : {}), ...(details ?? {}) });
    this.name = "SampleSourceError";
  }
}

// DECIDED: a file's text is made plain text as the contract reads it (contract.py _PLAIN_TEXT_PATTERN): every line
// break becomes a line feed, and any other control character, U+2028 or U+2029 a space. Nothing is cut: a text
// over the limits is refused by name.
export function plainText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .trim();
}

// A file's source id, upload:<skillId>:<fileName>, once per run: refused by name when the contract would refuse
// the id or the title, or when another input document of the run has the same name.
function checkedSourceId(skillId: string, name: string, seen: Set<string>): string {
  const id = uploadSourceId(skillId, name);
  if (!name || !ContractId.safeParse(id).success || ContractId.parse(id) !== id || name.length > LIMITS.inlineTitle) {
    throw new SampleSourceError(422, "test_source_name_invalid", "An input document's name cannot be sent to the document agents. Rename it, then generate again.", name);
  }
  if (seen.has(id)) {
    throw new SampleSourceError(422, "test_source_duplicate", `Two input documents are named "${name}". Remove one, then generate again.`, name);
  }
  seen.add(id);
  return id;
}

// Each input file's text as an inline source: id upload:<skillId>:<fileName>, title the file's name. Refused with a
// SampleSourceError naming the file when it is missing from storage, has no text this server can read (a PDF, an
// image), is longer than the contract takes, or would make an id the contract refuses; and when there are more
// files or more text in total than one request carries. Nothing is truncated or skipped.
export async function sampleInlineSources(
  objects: Deps["objects"],
  skill: Pick<SkillRecord, "id">,
  files: readonly SkillFile[],
): Promise<InlineSource[]> {
  if (files.length > MAX_INLINE_SOURCES) {
    throw new SampleSourceError(
      422,
      "too_many_test_sources",
      `A test document reads at most ${MAX_INLINE_SOURCES} input documents; this run has ${files.length}. Remove some, then generate again.`,
      undefined,
      { count: files.length, max: MAX_INLINE_SOURCES },
    );
  }
  const sources: InlineSource[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const name = file.name;
    const id = checkedSourceId(skill.id, name, seen);
    const data = await fileBytes(objects, skill.id, file);
    if (data === null) {
      throw new SampleSourceError(422, "test_source_missing", `The input document "${name}" is missing from storage. Upload it again.`, name);
    }
    const text = plainText(fileText(name, data));
    if (!text) {
      const kind = extname(name).toLowerCase() || "this file type";
      throw new SampleSourceError(
        422,
        "test_source_unreadable",
        `The input document "${name}" has no text the document agents can read (${kind}). Upload it as .docx, .pptx, .md or .txt.`,
        name,
      );
    }
    if (text.length > LIMITS.inlineText) {
      throw new SampleSourceError(
        422,
        "test_source_too_large",
        `The input document "${name}" has ${text.length.toLocaleString("en-US")} characters of text; a test document takes at most ${LIMITS.inlineText.toLocaleString("en-US")} from one document.`,
        name,
        { chars: text.length, max: LIMITS.inlineText },
      );
    }
    total += text.length;
    if (total > MAX_INLINE_TEXT_CHARS) {
      throw new SampleSourceError(
        422,
        "test_sources_too_large",
        `The input documents hold more than ${MAX_INLINE_TEXT_CHARS.toLocaleString("en-US")} characters of text together; the limit is reached at "${name}".`,
        name,
        { max: MAX_INLINE_TEXT_CHARS },
      );
    }
    sources.push(InlineSource.parse({ id, title: name, text }));
  }
  return sources;
}

// The run's input documents as the agents get them: the inline sources, in the run's file order, each with its
// derived labels for matching declared sources (request.ts uploadLabels); the figures /extract read, by file id; the
// files whose figures the run takes; and the notes on what was left out, cut or had no text layer.
export interface SampleInputs {
  inlineSources: InlineSource[];
  sources: CatalogSource[];
  extracted: Map<string, Found[]>;
  figureFiles: SkillFile[];
  notes: SampleInputNotes;
}

// DECIDED: a run's extractions are one call per file, one at a time (the agents run one extraction per instance),
// each within the client's 65 s, and all of them within the run's own SAMPLE_BUDGET_MS: a file still unread at that
// deadline is handled as a failed extraction, and the agents' runs get what is left of it. A cached file costs no
// call.

// DECIDED: a file the agents refuse (too large, encrypted, too many pages, a workbook past its bounds, unreadable, of
// another type than its name says) is left out of the run, PDF, Word or Excel alike, with a note saying why; only a
// failure of the call itself (unavailable, a timeout, an answer outside the contract) sends a Word file to this
// server's own reading, and leaves a PDF or a workbook out, as this server reads neither. A file
// over 20 MiB is never sent (contract.ts EXTRACT_MAX_BYTES).
const REFUSED_NOTE: Partial<Record<ExtractFailure, keyof SampleInputNotes>> = {
  too_large: "tooLarge",
  encrypted: "encrypted",
  too_many_pages: "tooManyPages",
  workbook_too_large: "workbookTooLarge",
  unreadable_document: "unread",
  unsupported_media_type: "unread",
  media_type_mismatch: "unread",
  refused: "unread",
};

// Whether a text holds anything but page markers.
const hasText = (text: string): boolean => text.replace(/\[\[page \d+\]\]/g, "").trim() !== "";

// Every input document of the run, handled as inputHandling says. Text files are read and refused exactly as
// sampleInlineSources does, and take their room first. A PDF, Word or Excel file's extracted text is one source with its
// page markers kept: cut, keeping its beginning, to what is left of the source's 400,000 characters and the run's
// 3,000,000, or left out once the run carries 20 sources; each is named in the notes. A PDF with no text layer
// gives no source and its rendered pages as figures. A file the agents refuse is left out (REFUSED_NOTE); when the
// call itself fails, a PDF or a workbook is left out and a Word file is read here instead. Missing files and bad names are refused
// by name, as before.
export async function prepareSampleInputs(
  objects: ObjectStore,
  skill: Pick<SkillRecord, "id">,
  files: readonly SkillFile[],
  client: AgentsClient,
  options: { signal?: AbortSignal; log?: (entry: LogEntry) => void; budgetMs?: number } = {},
): Promise<SampleInputs> {
  const notes: SampleInputNotes = structuredClone(NO_INPUT_NOTES);
  const handling = new Map(files.map((file) => [file.id, inputHandling(file.name)]));
  const textFiles = files.filter((file) => handling.get(file.id) === "text");
  const textSources = new Map((await sampleInlineSources(objects, skill, textFiles)).map((source) => [source.id, source]));
  const seen = new Set(textSources.keys());
  const extracted = new Map<string, Found[]>();
  const fromExtraction = new Map<string, string>();
  const unread = new Set<string>();
  const signal = AbortSignal.any([AbortSignal.timeout(options.budgetMs ?? SAMPLE_BUDGET_MS), ...(options.signal ? [options.signal] : [])]);
  let cached = 0;
  for (const file of files) {
    const kind = handling.get(file.id);
    if (kind === "excluded") notes.excluded.push(file.name);
    if (kind !== "extract") continue;
    const id = checkedSourceId(skill.id, file.name, seen);
    const data = await fileBytes(objects, skill.id, file);
    if (data === null) {
      throw new SampleSourceError(422, "test_source_missing", `The input document "${file.name}" is missing from storage. Upload it again.`, file.name);
    }
    const outcome: FileExtraction =
      data.byteLength > EXTRACT_MAX_BYTES ? { ok: false, code: "too_large" } : await extractFile(objects, client, skill.id, file, data, signal);
    const refused = outcome.ok ? undefined : REFUSED_NOTE[outcome.code];
    if (refused) {
      notes[refused].push(file.name);
      unread.add(file.id);
    } else if (outcome.ok) {
      if (outcome.cached) cached++;
      const { result } = outcome;
      extracted.set(file.id, extractedFigures(result));
      if (result.warnings.includes(EXTRACT_WARNINGS.noTextLayer)) {
        noteScanned(notes, file.name, result);
        continue;
      }
      // DECIDED: an answer with time_budget is partial (the agents stopped reading at their deadline); it is never
      // cached (extract.ts), its text is used and the file named as read only partly, and with no text at all it
      // is named as left out for that reason, never dropped silently.
      const partial = result.warnings.includes(EXTRACT_WARNINGS.timeBudget);
      if (result.truncated || result.warnings.includes(EXTRACT_WARNINGS.textTruncated)) notes.cut.push(file.name);
      const text = plainText(extractedText(result));
      if (hasText(text)) {
        fromExtraction.set(id, text);
        if (partial) notes.partial.push(file.name);
      } else if (partial) notes.outOfTime.push(file.name);
    } else if (extractMediaType(file.name) !== EXTRACT_MEDIA_TYPES.docx) {
      notes.unread.push(file.name);
      unread.add(file.id);
    } else {
      // A Word file /extract could not read is read here, with this server's own paragraphs and tables.
      const text = plainText(fileText(file.name, data));
      if (text) fromExtraction.set(id, text);
    }
  }
  // The extracted sources take the room the text files left, in the run's file order.
  let count = textSources.size;
  let total = [...textSources.values()].reduce((sum, source) => sum + source.text.length, 0);
  const inlineSources: InlineSource[] = [];
  const sources: CatalogSource[] = [];
  for (const file of files) {
    const id = uploadSourceId(skill.id, file.name);
    let source = textSources.get(id);
    const text = fromExtraction.get(id);
    if (!source && text !== undefined) {
      const room = Math.min(LIMITS.inlineText, MAX_INLINE_TEXT_CHARS - total);
      const fitted = count < MAX_INLINE_SOURCES && room > 0 ? cutText(text, room) : { text: "", cut: false };
      if (!fitted.text) {
        notes.overLimit.push(file.name);
        continue;
      }
      if (fitted.cut && !notes.cut.includes(file.name)) notes.cut.push(file.name);
      source = InlineSource.parse({ id, title: file.name, text: fitted.text });
      count++;
      total += fitted.text.length;
    }
    if (!source) continue;
    inlineSources.push(source);
    sources.push({ doc_id: id, labels: uploadLabels(file.name, file.kind), upload: true });
  }
  const figureFiles = files.filter((file) => handling.get(file.id) !== "excluded" && !unread.has(file.id));
  (options.log ?? defaultLog)({
    at: "skills.sample",
    skillId: skill.id,
    outcome: "inputs",
    sources: inlineSources.length,
    extracted: extracted.size,
    cached,
    excluded: notes.excluded.length,
    noTextLayer: notes.noTextLayer.length,
    unread: notes.unread.length,
    cut: notes.cut.length,
    overLimit: notes.overLimit.length,
  });
  return { inlineSources, sources, extracted, figureFiles, notes };
}

// The request as the agents' gate reads its body (client.ts runBody: the request is the text of one message), in
// bytes, so a request over the gate's cap is refused here, by the web, rather than with a 413 from the agents.
export function sampleBodyBytes(request: GenerationRequest): number {
  const envelope = { appName: "skill", userId: request.principal.userId, sessionId: randomUUID(), newMessage: { role: "user", parts: [{ text: JSON.stringify(request) }] }, streaming: true };
  return Buffer.byteLength(JSON.stringify(envelope), "utf8");
}

// --- the sections -----------------------------------------------------------------------------------------------

const sha = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);

// Each section's generation hash: what skill.md says of it (lib/skill.ts sectionHash, as diffSkills compares), the
// structured metadata that sets its kind, condition and mapping, and, for a section a sub skill writes, that sub
// skill's id, revision and expectation, so an edit to the sub skill marks the section changed. A unit stores the
// hash it was written under, so a later edit to the skill says which sections it changed.
export function sampleSectionHashes(skill: SkillRecord, subSkills?: SubSkillRoutes): Map<string, string> {
  return new Map(
    skillOutline(skill).map(({ id, parsed, metadata }) => {
      const routing = subSkills?.get(id);
      const route = routing && "skillId" in routing ? [routing.skillId, routing.skillRev, routing.expectation] : null;
      return [id, sha(route ? [parsed.contentHash, metadata ?? null, route] : [parsed.contentHash, metadata ?? null])];
    }),
  );
}

const asSkill = (sections: { id: string; hash: string }[]): Skill => ({
  id: "",
  version: "",
  title: "",
  raw: "",
  sections: sections.map(({ id, hash }) => ({ id, heading: "", expectation: "", sources: [], contentHash: hash }) as ParsedSection),
});

export interface SampleChanges {
  // The skill's current sections whose generation changed since the document: edited, added since it, or decided
  // by a changed answer, in the skill's order. Each one can be regenerated.
  sections: string[];
  // The document's sections the skill no longer has. Shown as removed, never requested.
  removed: string[];
  // Why every section is affected, when a skill-wide change touches them all.
  skillWide: string[];
}

// What changed since a test document was written, by section: the existing affected-sections diff (lib/skill.ts
// diffSkills) over each unit's stored hash and the skill's current ones, and the sections a changed answer
// decides (lib/questions.ts affectedSections). A change to the model or the input documents touches every section,
// and says so; so does a rules or guardrails change when no section changed.
export function sampleChanges(
  skill: SkillRecord,
  iteration: Pick<SkillIteration, "rules" | "guardrails" | "model" | "units" | "answers" | "source_ids" | "input_record" | "input_selection">,
  options: { answers?: Record<string, string>; testerEmail?: string; subSkills?: SubSkillRoutes } = {},
): SampleChanges {
  const units = readSampleUnits(iteration.units);
  const current = sampleSectionHashes(skill, options.subSkills);
  const changed = new Set(
    diffSkills(
      asSkill(units.map((unit) => ({ id: unit.sectionId, hash: unit.hash }))),
      asSkill([...current].map(([id, hash]) => ({ id, hash }))),
    ),
  );
  if (options.answers) {
    const keys = changedInputKeys({ answers: iteration.answers ?? {} } as never, { answers: options.answers } as never);
    for (const id of affectedSections(authorNeeds(skill), [...current.keys()], keys)) changed.add(id);
  }
  const [rules, guardrails] = resolveEvaluation(skill);
  const skillWide: string[] = [];
  const rulesChanged = rules !== iteration.rules.trim() || guardrails !== iteration.guardrails.trim();
  if (rulesChanged) skillWide.push("The skill's rules or guardrails changed.");
  if (skill.model.trim() !== iteration.model.trim()) skillWide.push("The skill's model changed.");
  if (inputsChanged(skill, iteration, options.testerEmail ?? "")) skillWide.push("The input documents changed.");
  const order = [...current.keys()];
  const removed = [...changed].filter((id) => !current.has(id));
  const edited = order.filter((id) => changed.has(id));
  // Every builder chat turn sends the rules back, often reworded, so a rules change alone does not outweigh the
  // sections an edit actually changed. A new model or new input documents still touch every section.
  const rulesOnly = rulesChanged && skillWide.length === 1;
  return { sections: skillWide.length && !(rulesOnly && edited.length) ? order : edited, removed, skillWide };
}

// Each input document of a run as the iteration records it: its source id and the stored file's revision. Replacing
// a file keeps its name, and so its upload: id, but skills/files.ts addFile gives the new file a new id, so the file
// id is the revision (the metadata holds no checksum or upload time).
export function inputRecord(skill: Pick<SkillRecord, "id">, files: readonly SkillFile[]): { id: string; file_id: string; size: number }[] {
  return files.map((file) => ({ id: uploadSourceId(skill.id, file.name), file_id: file.id, size: file.size }));
}

// Whether this run's input documents differ from the document's: another set of files, or a file replaced since.
// A document from before input_record compares its source ids only.
// A run that chose its input files is compared on those files only, so a file added since does not change it; one
// of them removed since does.
function inputsChanged(skill: SkillRecord, iteration: Pick<SkillIteration, "source_ids" | "input_record" | "input_selection">, testerEmail: string): boolean {
  const chosen = new Set(iteration.input_selection ?? []);
  const files = sampleInputFiles(skill, testerEmail).filter((file) => !chosen.size || chosen.has(file.name));
  if (iteration.input_record) {
    const key = (entries: { id: string; file_id: string }[]) => JSON.stringify(entries.map((entry) => [entry.id, entry.file_id]));
    return key(inputRecord(skill, files)) !== key(iteration.input_record);
  }
  return JSON.stringify(files.map((file) => uploadSourceId(skill.id, file.name))) !== JSON.stringify(iteration.source_ids ?? []);
}

// --- the run ----------------------------------------------------------------------------------------------------

const refuse = (status: number, code: string, message: string, details?: unknown) => new HttpError(status, code, message, details);

// The answers sent as the request's inputs: only keys the skill asks for, held to the contract's limits
// (request.ts checkedInputs). An empty answer is no answer. Refused by key, never by value.
export function sampleAnswers(skill: SkillRecord, raw: Record<string, string> | undefined): Record<string, string> {
  const keys = new Set(authorNeeds(skill).inputs.map((need) => need.key));
  const entries = Object.entries(raw ?? {}).filter(([, value]) => typeof value === "string" && value.trim() !== "");
  const unknown = entries.filter(([key]) => !keys.has(key)).map(([key]) => key);
  if (unknown.length) throw refuse(422, "unknown_input", "The skill does not ask for that input.", { keys: unknown });
  return checkedInputs(Object.fromEntries(entries));
}

// The answers to the skill's structuring questions for this run: only questions the skill asks, by their text. An
// empty answer is no answer. Refused by count, never by the question or the value.
export function sampleStructuring(skill: SkillRecord, raw: Record<string, string> | undefined): Record<string, string> {
  const questions = new Set(authorNeeds(skill).structuringQuestions);
  const entries = Object.entries(raw ?? {}).filter(([, value]) => typeof value === "string" && value.trim() !== "");
  const unknown = entries.filter(([question]) => !questions.has(question)).length;
  if (unknown) throw refuse(422, "unknown_question", "The skill does not ask that question.", { count: unknown });
  return Object.fromEntries(entries);
}

// What the run sends as the request's author instructions (`instructions`): the test case, then the answers to the
// skill's structuring questions, as a real document sends them (lib/questions.ts withStructuringAnswers); held to
// that field's limits, refused and never cut.
export function sampleInstructions(testInputs: string | undefined, structuring: Readonly<Record<string, string>> = {}): string | undefined {
  const text = withStructuringAnswers(testInputs?.trim() ? testInputs.trim() : undefined, structuring);
  return text ? authorInstructions(text) : undefined;
}

export interface SampleRunInput {
  skill: SkillRecord;
  iterationId: string;
  principal: User;
  inlineSources: InlineSource[];
  // Each inline source with its derived labels (prepareSampleInputs); omitted, a source has none.
  sources?: CatalogSource[];
  // The run's input files, all of them (request.ts GenerationInput.sample.uploads); omitted, the inline sources'.
  uploads?: number;
  answers: Record<string, string>;
  testInputs?: string;
  // The answers to the skill's structuring questions, by question (sampleStructuring).
  structuring?: Record<string, string>;
  // The sections to regenerate; omitted writes them all.
  sectionIds?: readonly string[];
  // The sections the skill hands to sub skills (skills/subSkills.ts resolveSubSkills).
  subSkills?: SubSkillRoutes;
  // The run template's guidance by section id (render/templateMapping.ts runGuidance), added to each expectation.
  templateGuidance?: ReadonlyMap<string, string>;
  client: AgentsClient;
  budgetMs?: number;
  log?: (entry: LogEntry) => void;
  principalSecret?: string;
}

export interface SampleRunResult {
  // The units this run wrote, by section id, with the agent that wrote each.
  written: Map<string, SampleUnit>;
  // Every section of the skill as the request plans it: its kind, its sources and the web's source note.
  plans: SectionPlanInput[];
  requested: string[];
  stop?: SampleStop;
}

const noCatalog = async (): Promise<CatalogSource | null> => null;

const STOP_STATUS: Readonly<Record<string, number>> = { agents_timeout: 504, sample_timeout: 504, agents_unavailable: 503 };

// The sample's units from the agents, in runs (documents/agentGeneration.ts generateWithAgents), within the
// budget. Refusals before the first run (the request, the body cap) are thrown; a stop after it is returned with
// the units written before it.
export async function runSample(input: SampleRunInput): Promise<SampleRunResult> {
  const { skill } = input;
  const log = input.log ?? defaultLog;
  const documentId = `sample:${skill.id}:${input.iterationId}`;
  const plan = await buildGenerationRequest({
    skill,
    documentId,
    sourceDocIds: [],
    inputs: input.answers,
    authorInstructions: sampleInstructions(input.testInputs, input.structuring),
    principal: input.principal,
    correlationId: randomUUID(),
    catalog: noCatalog,
    ...(input.sectionIds?.length ? { sectionIds: input.sectionIds } : {}),
    sample: { inlineSources: input.inlineSources, ...(input.sources ? { sources: input.sources } : {}), uploads: input.uploads ?? input.inlineSources.length },
    ...(input.principalSecret ? { principalSecret: input.principalSecret } : {}),
    ...(input.subSkills ? { subSkills: input.subSkills } : {}),
    ...(input.templateGuidance ? { templateGuidance: input.templateGuidance } : {}),
  });
  const bytes = sampleBodyBytes(plan.request);
  if (bytes > MAX_BODY_BYTES) {
    throw new SampleSourceError(413, "test_sources_too_large", "The input documents make the request larger than the document agents take (8 MB). Remove some, then generate again.", undefined, {
      bytes,
      max: MAX_BODY_BYTES,
    });
  }
  const plans = sectionPlans(
    skill,
    sampleSources({ sourceDocIds: [], sample: { inlineSources: input.inlineSources, sources: input.sources } }),
    undefined,
    input.subSkills,
    input.uploads ?? input.inlineSources.length,
    input.templateGuidance,
  );
  const byId = new Map(plans.map((section) => [section.id, section]));
  const hashes = sampleSectionHashes(skill, input.subSkills);
  const agents = new Map<string, string>();
  const written = new Map<string, SampleUnit>();
  const ids = { at: "skills.sample", skillId: skill.id, iterationId: input.iterationId, correlationId: plan.request.correlationId };
  log({ ...ids, outcome: "started", sections: plan.request.sections.length, sources: input.inlineSources.length });

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), input.budgetMs ?? SAMPLE_BUDGET_MS);
  let stop: GenerationStop | undefined;
  try {
    const events = generateWithAgents({
      client: input.client,
      appName: plan.appName,
      request: plan.request,
      docId: documentId,
      skillRev: skill.version,
      signal: deadline.signal,
      log,
      onActivity: (activity) => {
        if (activity.type === "unit") agents.set(activity.sectionId, activity.agent);
      },
    });
    for await (const event of events) {
      if (event.type === "stop") {
        stop = event.stop;
        break;
      }
      const unit = event.unit;
      const section = byId.get(unit.sectionId);
      const notApplicable = (unit.note ?? "").startsWith(NOT_APPLICABLE_NOTE);
      written.set(unit.sectionId, {
        sectionId: unit.sectionId,
        heading: unit.heading || String(section?.heading ?? ""),
        kind: String(section?.kind ?? "evidence"),
        status: notApplicable ? "NOT_APPLICABLE" : (unit.status as SampleUnit["status"]),
        contentMd: unit.contentMd,
        citations: unit.citations,
        note: (notApplicable ? (unit.note ?? "").slice(NOT_APPLICABLE_NOTE.length) : (unit.note ?? "")).trim(),
        agent: agents.get(unit.sectionId) ?? "",
        sources: [...(section?.sources ?? [])],
        sourceNote: String(section?.note ?? ""),
        hash: hashes.get(unit.sectionId) ?? "",
        generatedIn: input.iterationId,
      });
    }
  } finally {
    clearTimeout(timer);
  }
  const timedOut = deadline.signal.aborted;
  const sampleStop: SampleStop | undefined = stop
    ? {
        code: timedOut ? "sample_timeout" : stop.code,
        message: timedOut
          ? `The test document ran out of time after ${written.size} section${written.size === 1 ? "" : "s"}. Regenerate the sections not generated.`
          : stop.message,
        ...(stop.nextSectionId ? { nextSectionId: stop.nextSectionId } : {}),
      }
    : undefined;
  log({ ...ids, outcome: sampleStop ? "stopped" : "done", code: sampleStop?.code, generated: written.size });
  return { written, plans, requested: plan.request.sections.map((section) => section.id), ...(sampleStop ? { stop: sampleStop } : {}) };
}

// The iteration's units, one per section of the skill in its order: the ones this run wrote; for a section it was
// not asked to regenerate, the base document's unit unchanged; and NOT_GENERATED for any other, a requested section
// the run stopped before writing included, so the document shows which sections still need a retry.
export function sampleUnits(result: SampleRunResult, base: SampleUnit[], iterationId: string): SampleUnit[] {
  const kept = new Map(base.map((unit) => [unit.sectionId, unit]));
  return result.plans.map((section) => {
    const fresh = result.written.get(section.id);
    if (fresh) return fresh;
    const earlier = result.requested.includes(section.id) ? undefined : kept.get(section.id);
    if (earlier) return earlier;
    return {
      sectionId: section.id,
      heading: String(section.heading ?? ""),
      kind: String(section.kind ?? "evidence"),
      status: "NOT_GENERATED",
      contentMd: "",
      citations: [],
      note: result.stop && result.requested.includes(section.id) ? result.stop.message : "",
      agent: "",
      sources: [...(section.sources ?? [])],
      sourceNote: String(section.note ?? ""),
      hash: "",
      generatedIn: iterationId,
    };
  });
}

// Whether a run belongs to this person: a tester's run names them (generated_by_email); the owner's carries no
// tester's e-mail, or the owner's own.
export function ownRun(item: Pick<SkillIteration, "id">, email: string, owner: boolean): boolean {
  const by = String((item as { generated_by_email?: string }).generated_by_email ?? "").trim().toLowerCase();
  const me = email.trim().toLowerCase();
  return owner ? !by || by === me : Boolean(me) && by === me;
}

export interface SampleIterationOptions {
  principal: User;
  client?: AgentsClient;
  baseUrl?: string;
  budgetMs?: number;
  log?: (entry: LogEntry) => void;
}

// Generate one test document with the agents and append it to the record, as addIteration does for the model path:
// a creator's run saves the recipe sent with it, a tester's never changes it. Mutates and returns `skill`; the
// caller persists it and writes the example object.
export async function addSampleIteration(
  deps: Pick<Deps, "objects" | "now">,
  skill: SkillRecord,
  input: IterationInput & { answers?: Record<string, string>; structuring?: Record<string, string>; section_ids?: string[]; base_iteration?: string; input_files?: string[] },
  tester: IterationTester | undefined,
  options: SampleIterationOptions,
): Promise<SkillRecord> {
  const [rules, guardrails, criteria] = tester
    ? resolveEvaluation(skill)
    : applyEvaluation(skill, { rules: input.rules ?? "", guardrails: input.guardrails ?? "", criteria: input.criteria ?? "" });
  const testerEmail = tester?.email ?? "";
  const sectionIds = [...new Set((input.section_ids ?? []).map((id) => id.trim()).filter(Boolean))];
  let base: SkillIteration | undefined;
  if (sectionIds.length) {
    base = requireOwnBase(skill, testerEmail, input.base_iteration);
    if (!readSampleUnits(base.units).length) {
      throw refuse(409, "regenerate_needs_sections", "Choose a test document written as sections to regenerate some of its sections.");
    }
    const outline = new Set(skillOutline(skill).map((section) => section.id));
    const unknown = sectionIds.filter((id) => !outline.has(id));
    if (unknown.length) throw refuse(422, "unknown_section", "The skill has no section of that id.", { sectionIds: unknown });
  }
  const answers = sampleAnswers(skill, input.answers);
  const structuring = sampleStructuring(skill, input.structuring);
  // A regeneration rewrites its sections with the same case as the rest of the document unless a new one is given.
  const testInputs = input.test_inputs?.trim() ? input.test_inputs : (base?.test_inputs ?? "");
  // A regeneration follows the template its base document followed unless another is chosen.
  const template = input.template?.trim()
    ? chosenTemplate(skill, testerEmail, input.template)
    : (runTemplates(skill, testerEmail).find((item) => item.name === base?.template) ?? chosenTemplate(skill, testerEmail, ""));
  // The template's guidance fits in what the test case and the structuring answers leave of the author's instructions.
  const answered = withStructuringAnswers(undefined, structuring)?.length ?? 0;
  const guidance = await templateGuidance(deps.objects, skill, template, LIMITS.instructions - testInputs.trim().length - 2 - (answered ? answered + 2 : 0));
  // The input files chosen for the run; a regeneration reads its base document's choice unless another is made.
  const selection = runInputSelection(skill, testerEmail, input);
  const files = chosenInputFiles(skill, testerEmail, selection);
  const client = options.client ?? agentsClient({ baseUrl: options.baseUrl ?? sampleAgentsUrl() });
  const started = Date.now();
  const inputs = await prepareSampleInputs(deps.objects, skill, files, client, { log: options.log, budgetMs: options.budgetMs ?? SAMPLE_BUDGET_MS });
  const { inlineSources } = inputs;
  const iterationId = token(4);
  const result = await runSample({
    skill,
    iterationId,
    principal: options.principal,
    inlineSources,
    sources: inputs.sources,
    uploads: files.length,
    answers,
    testInputs: [testInputs.trim(), guidance].filter(Boolean).join("\n\n"),
    structuring,
    sectionIds,
    ...(input.subSkills ? { subSkills: input.subSkills } : {}),
    templateGuidance: await runGuidance(deps.objects, skill, template),
    client,
    // What the extractions left of the budget.
    budgetMs: Math.max(1, (options.budgetMs ?? SAMPLE_BUDGET_MS) - (Date.now() - started)),
    log: options.log,
  });
  if (!result.written.size && result.stop) {
    throw refuse(STOP_STATUS[result.stop.code] ?? 502, result.stop.code, result.stop.message);
  }
  const units = sampleUnits(result, base ? readSampleUnits(base.units) : [], iterationId);
  const { figures } = await runFigures(deps.objects, skill, inputs.figureFiles, inputs.extracted);
  // The figures go under the sections that ask for them, and only the rest after the sections.
  const placed = sectionFigures(skill.id, units, figures);
  const output = `${renderSampleDocument(skill.name, units, placed.blocks)}${figuresAppendix(skill.id, placed.rest)}`;
  const mine = testerEmail ? skill.testers.find((item) => item.email.toLowerCase() === testerEmail.toLowerCase()) : undefined;
  skill.iterations.push({
    id: iterationId,
    output,
    rules,
    guardrails,
    criteria,
    model: skill.model.trim(),
    generated_by: tester?.name ?? "",
    test_inputs: testInputs.trim(),
    input_files: files.map((item) => item.name || ""),
    ...(template ? { template: template.name } : {}),
    created_at: nowLabel(deps.now()),
    generated_for: skill.version,
    engine: "agents",
    // No prompt_version: the agents record one per unit (documents/agentGeneration.ts UnitGeneration), but a sample's
    // units (lib/sampleRun.ts SampleUnit) do not keep it, so there is no single value to store here.
    units: units as unknown as Record<string, unknown>[],
    answers,
    ...(Object.keys(structuring).length ? { structuring_answers: structuring } : {}),
    source_ids: inlineSources.map((source) => source.id),
    input_record: inputRecord(skill, files),
    ...(selection.length ? { input_selection: files.map((item) => item.name) } : {}),
    ...(hasInputNotes(inputs.notes) ? { input_notes: inputs.notes as unknown as Record<string, string[]> } : {}),
    ...(base ? { based_on: base.id, regenerated_sections: result.requested } : {}),
    ...(result.stop ? { stop: result.stop } : {}),
    ...(testerEmail ? { generated_by_email: testerEmail, round: Number((mine as { round?: number } | undefined)?.round) || 1 } : {}),
  });
  return skill;
}

// --- the test panel's view --------------------------------------------------------------------------------------

export interface SampleTestRun {
  // Whether the test document goes to the document agents here.
  agents: boolean;
  // What the skill asks before a run, with this viewer's last answers (from their latest test document): the
  // inputs, and the skill's structuring questions.
  inputs: InputQuestion[];
  structuring: StructuringQuestion[];
  sections: { id: string; heading: string; kind: string }[];
  // What changed since this viewer's latest test document written as sections, or null when there is none.
  changes: (SampleChanges & { iterationId: string }) | null;
  // With the agents configured, what this viewer's next run leaves out and the PDFs known to have no text layer,
  // with the panel's note (lib/sampleRun.ts inputNotice); null when there is nothing to say.
  notes: ({ excluded: string[]; tooLarge: string[] } & ScannedNotes & { message: string }) | null;
}

// The Builder's test panel: whether the agents write the test document, the inputs it can be given, the skill's
// sections, and which of them changed since the viewer's latest test document. The owner and assigned testers only.
// `scanned` names the run's PDFs its extraction cache knows have no text layer (cachedNoTextLayer).
export function sampleTestRun(
  skill: SkillRecord,
  user: Pick<User, "email">,
  env: Record<string, string | undefined> = process.env,
  subSkills?: SubSkillRoutes,
  scanned: ScannedNotes = { noTextLayer: [], pagesCapped: [], pagesShown: [] },
): SampleTestRun {
  if (!sampleCaller(skill, user)) {
    throw refuse(403, "sample_not_allowed", "Only the skill's owner, or an assigned tester during SME review, can test this skill.");
  }
  const email = user.email.trim().toLowerCase();
  const owner = skill.owner.trim().toLowerCase() === email;
  const mine = skill.iterations.filter((item) => readSampleUnits(item.units).length > 0 && ownRun(item, email, owner));
  const latest = mine.at(-1);
  const outline = skillOutline(skill);
  const kinds = new Map(readOutline(outline.map(({ id, parsed, metadata }) => ({ id, heading: parsed.heading, metadata }))).map((entry) => [entry.id, entry.declaration.kind]));
  const headings = new Map(outline.map(({ id, parsed }) => [id, parsed.heading || id]));
  const notes = { ...sampleExclusions(skill, owner ? "" : email), noTextLayer: [...scanned.noTextLayer], pagesCapped: [...scanned.pagesCapped], pagesShown: [...scanned.pagesShown] };
  const stored = latest ? { answers: latest.answers ?? {}, structuring: latest.structuring_answers ?? {}, skipped: [], skippedStructuring: [], answeredBy: "", answeredAt: "" } : null;
  // Each input is asked in the words its section declares, when it declares them, as on a real document.
  const view = questionsView(skill.id, authorNeeds(skill), headings, stored, declaredQuestions(outline));
  return {
    agents: Boolean(sampleAgentsUrl(env)),
    inputs: view.inputs,
    structuring: view.structuring,
    sections: outline.map(({ id }) => ({ id, heading: headings.get(id) ?? id, kind: kinds.get(id) ?? "evidence" })),
    changes: latest ? { iterationId: latest.id, ...sampleChanges(skill, latest, { testerEmail: owner ? "" : email, subSkills }) } : null,
    notes: sampleAgentsUrl(env) && hasInputNotes(notes) ? { ...notes, message: inputNotice(notes) } : null,
  };
}
