import { cutText } from "../render/comments";
import { createHmac } from "node:crypto";
import { parseSkill } from "../../lib/skill";
import { readOutline, sectionNeeds, type SectionDeclaration, type SectionNeeds } from "../../lib/sectionKinds";
import type { SkillSection as ParsedSection } from "../../lib/types";
import { normalizeEmail } from "../../shared/email";
import { z } from "zod";
import type { SkillRecord } from "../../shared/api/skills";
import { canDo } from "../auth/rbac";
import { config } from "../config";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { requireKnowledgeAccess } from "../knowledge/v2/access";
import type { SubSkillRoutes } from "../skills/subSkills";
import { renderMarkdown, sectionMetadataByAnchor } from "../skills/workspace";
import type { User } from "../users/store";
import {
  CONTRACT_VERSION,
  ContractId,
  LIMITS,
  MAX_INPUTS,
  MAX_SOURCE_LABELS,
  SectionPlan,
  checkedRequest,
  publishedVersion,
  type GenerationRequest,
  type InlineSource,
  type SectionKind,
  type SectionPlanInput,
} from "./contract";
import { authorInstructions, skillInstructions } from "./instructions";
import { NONCLINICAL_REPORT_QUALIFIERS, NONCLINICAL_STUDY_REPORT, SOURCE_ALIASES } from "./sourceAliases";

// The GenerationRequest for one document, built from the published skill it pins, the knowledge-layer documents
// chosen as its sources and the person's inputs, and the agents' app that runs it. The web resolves everything
// the agents cannot look up for themselves (contract.py, "Why the request carries the outline"), and refuses
// rather than guesses: a draft skill, a document with no type, a source the catalog does not hold or the person
// may not read. Nothing is dropped silently. The request is held to the contract before it is returned.

// The agents' apps (ADK app names): one per type with its own agent, registered ahead of time, and the `skill`
// app, which builds and hosts an agent from its skill for a document type with none of its own.
export const AGENT_APPS = ["nco", "qcs_ez", "protocol", "qos", "sap", "smp", "skill"] as const;
export type AgentApp = (typeof AGENT_APPS)[number];
// The document types that have an agent of their own. A specific app accepts only its own type.
export const SPECIFIC_DOCUMENT_TYPES = ["nco", "qcs_ez", "protocol", "qos", "sap", "smp"] as const;
export type SpecificDocumentType = (typeof SPECIFIC_DOCUMENT_TYPES)[number];
export const SKILL_APP: AgentApp = "skill";

// DECIDED: document types are open and come from the skill. The skill's free-text `document_type` is normalised
// to a slug and sent as the request's documentType, whatever it names. A type equal to one of
// SPECIFIC_DOCUMENT_TYPES runs on that type's own, pre-registered agent; any other type gets its own agent, built
// from its skill by the agents' `skill` app, under its own name, so a skill that defines a document type de novo
// needs no code change here or in the agents. Later phases: the skill chooses a capability per section (phase 2),
// and an evaluation gate runs at publish (phase 3).

// The names a skill may use for a type that has its own agent, already normalised, mapped onto that type. They
// only ever map onto a specific type and never refuse a name they do not list.
export const DOCUMENT_TYPE_ALIASES: Readonly<Record<string, SpecificDocumentType>> = {
  nonclinical_overview: "nco",
  qcs: "qcs_ez",
  quality_control_summary: "qcs_ez",
  clinical_study_protocol: "protocol",
  quality_overall_summary: "qos",
  statistical_analysis_plan: "sap",
  study_monitoring_plan: "smp",
};

const MAX_DOCUMENT_TYPE_LENGTH = 64;

// What a section that declares no sources may draw on. "documentSources": every source chosen for the document.
// "none": no source, so the agents return the section for an author (their rule for an empty list).
//
// DECIDED: the default is "documentSources". The person chooses the document's sources when creating it, so a
// section's citations stay within that choice, and an author reviews every unit before it is used. The agents
// still read only the intersection with the request's sourceIds, never the corpus.
export type SectionsWithoutSources = "documentSources" | "none";
export const DEFAULT_SECTIONS_WITHOUT_SOURCES: SectionsWithoutSources = "documentSources";

// DECIDED: at most this many sources for one document, so the catalog lookups stay bounded. The contract allows
// more (contract.py MAX_SOURCES); the web's own cap is the lower one.
export const MAX_DOCUMENT_SOURCES = 50;
// How many catalog lookups run at once.
export const CATALOG_LOOKUP_CONCURRENCY = 8;

// DECIDED: the most sections one run of the agents takes. The agents write 4 sections at once
// (composer.py section_concurrency) and give a step at most 30 s (subagents.py DEFAULT_STEP_TIMEOUT_S). An
// evidence section takes two steps, its writer and the quality checker the composer runs by default, so a
// section may take 60 s: 16 sections are 4 waves of 4, 240 s in the worst case, inside the client's 280 s
// (client.ts OVERALL_TIMEOUT_MS). Most sections finish far sooner; a run that still runs out resumes.
export const MAX_SECTIONS_PER_RUN = 16;

// A source of the document as the catalog holds it: its doc_id and its knowledge-layer document_type_labels.
export interface CatalogSource {
  doc_id: string;
  labels: string[];
  // A sample run's uploaded file: its labels are derived from it (uploadLabels) and matched as declaredMatchesUpload
  // reads them, never sent to the agents as catalog labels.
  upload?: boolean;
}

// The catalog's record of a knowledge-layer document for this reader, or null for one it does not hold.
export type CatalogLookup = (docId: string) => Promise<CatalogSource | null>;

// The catalog lookup the routes use: the Library's own record read, so a document the Library would answer 404
// for (unknown, or with no published run outside review mode) is unknown here too.
export function catalogLookup(deps: Deps, user: User): CatalogLookup {
  return async (docId) => {
    try {
      requireKnowledgeAccess(user);
      const reply = await deps.searchV2.call("documents", { doc_ids: [docId] });
      const document = reply.documents.find((doc) => doc.doc_id === docId && doc.status === "loaded");
      return document ? { doc_id: docId, labels: document.document_type ? [document.document_type] : [] } : null;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
  };
}

export interface GenerationInput {
  // The skill as stored; it must be published.
  skill: SkillRecord;
  documentId: string;
  // The caller's document type, used only when the skill names none (documentTypeFor).
  documentType?: string;
  // The knowledge-layer doc_ids chosen as the document's sources.
  sourceDocIds: string[];
  inputs?: Record<string, string>;
  // The document author's instructions for this document (instructions.ts authorInstructions); never logged.
  authorInstructions?: string;
  principal: User;
  correlationId: string;
  catalog: CatalogLookup;
  sectionsWithoutSources?: SectionsWithoutSources;
  // The section ids to generate, in any order; omitted builds the whole skill. requestedSections resolves this
  // against the skill's own order and adds a kept section's governing field when it was not itself requested.
  sectionIds?: readonly string[];
  // The key of the opaque principal id; omitted reads the web's SESSION_SECRET (config().sessionSecret).
  principalSecret?: string;
  // A sample run of a draft skill: the Skill Builder's test document. Its sources are the skill's uploaded files,
  // carried as text (inlineSources, each id also one of sourceIds), never knowledge-layer documents, so
  // sourceDocIds must be empty and the catalog is not asked. Only the skill's owner or an assigned tester may run
  // one, and only a sample run may name a skill that is not published.
  // `sources` gives each inline source its derived labels (uploadLabels), by id and in the same order; omitted, a
  // source has none.
  // `uploads` is the run's input files, all of them, whether or not each gave a text source.
  sample?: { inlineSources: InlineSource[]; sources?: CatalogSource[]; uploads?: number };
  // The sections an orchestration skill hands to sub skills, resolved by skills/subSkills.ts resolveSubSkills.
  subSkills?: SubSkillRoutes;
  // The template's guidance under each section's heading, by section id (render/templateMapping.ts
  // sectionGuidance), added to that section's expectation (withTemplateGuidance).
  templateGuidance?: TemplateGuidance;
}

export type TemplateGuidance = ReadonlyMap<string, string>;

export const TEMPLATE_GUIDANCE_LEAD = "The template's guidance for this section:";

// DECIDED: a drafted section (evidence or extract) whose heading has guidance in the template gets it after its
// own expectation, so the drafter writes to the template's own guidance. Never a contract change (expectation is
// already a field) and never a refusal: the guidance is cut to the room the contract's expectation limit leaves
// (LIMITS.expectation) on a code point boundary (cutText), and left out when there is none. A section written by a
// sub skill keeps the sub skill's
// expectation alone.
export function withTemplateGuidance(expectation: string, guidance: string | undefined): string {
  const text = (guidance ?? "").trim();
  if (!text) return expectation;
  const head = `${expectation.trim() ? `${expectation.trimEnd()}\n\n` : ""}${TEMPLATE_GUIDANCE_LEAD}\n`;
  const room = LIMITS.expectation - head.length;
  if (room < 40) return expectation;
  return `${head}${cutText(text, room)}`;
}

const refuse = (status: number, code: string, message: string, details?: unknown) =>
  new HttpError(status, code, message, details);

// The person may generate documents (docgen.generate) and read the Library the sources come from.
function checkPrincipal(user: User): void {
  if (!canDo(user.persona, "docgen.generate")) throw refuse(403, "forbidden", "Not allowed to generate documents.");
  requireKnowledgeAccess(user);
}

// The statuses in which an assigned tester acts on a skill: SME testing, under way or complete (skills/service.ts
// runIterationLocked testerRun).
export const TESTING_STATUSES: ReadonlySet<string> = new Set(["mvp-review", "mvp-complete"]);

// The people who may run a sample of a skill: its owner, whatever its status, or one of its assigned testers while
// the skill is in SME testing (skills/lifecycle.ts samePrincipal and isTester, by normalised e-mail).
//
// DECIDED: this is runIteration's own rule (testerRun), not a wider one. A tester assigned while the skill is still
// a draft is refused here, by the test-run view and by the iterations route alike, until the owner sends the skill
// for SME review.
export function sampleCaller(skill: Pick<SkillRecord, "owner" | "testers" | "status">, user: Pick<User, "email">): boolean {
  const email = normalizeEmail(user.email);
  if (!email) return false;
  if (normalizeEmail(skill.owner) === email) return true;
  return TESTING_STATUSES.has(skill.status) && skill.testers.some((tester) => normalizeEmail(tester.email) === email);
}

// A published skill at a published version: status "published" and a major.minor label from 1.0.
//
// DECIDED: relaxed only for a sample run by the skill's owner or an assigned tester, which may name a draft (the
// agents lift their own published-version rule only when the request says sample: true). Anyone else running a
// sample is refused whatever the skill's status, so a sample never becomes a way round the published rule.
export function checkPublished(skill: SkillRecord, sample?: { principal: Pick<User, "email"> }): void {
  if (sample) {
    if (!sampleCaller(skill, sample.principal)) {
      throw refuse(403, "sample_not_allowed", "Only the skill's owner, or an assigned tester during SME review, can test this skill.");
    }
    return;
  }
  if (skill.status !== "published" || !publishedVersion(skill.version)) {
    throw refuse(409, "skill_not_published", "Only a published skill can generate a document.");
  }
}

const SourceDocId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/);

// --- the document type and its agent ----------------------------------------------------------------------------

// A free-text document type as a slug (contract.ts DOCUMENT_TYPE_PATTERN): trimmed and lower-cased, each run of
// characters other than a-z and 0-9 made one "_", "_" stripped from both ends, at most 64 characters. Empty
// when nothing is left.
export function documentTypeSlug(value: string | undefined): string {
  const slug = (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.slice(0, MAX_DOCUMENT_TYPE_LENGTH).replace(/_+$/, "");
}

// The names a type with its own agent goes by once a title is read loosely, as word lists in slug order. A title
// maps onto a type when it begins with one of these (see fuzzyType), so a trailing qualifier ("Nonclinical Overview
// - Pharmacokinetics") still names the type. Only the types a skill title commonly carries are listed.
const FUZZY_TYPE_NAMES: ReadonlyArray<readonly [readonly string[], SpecificDocumentType]> = [
  [["nonclinical", "overview"], "nco"],
  [["nco"], "nco"],
  [["qcs", "ez"], "qcs_ez"],
  [["qcs"], "qcs_ez"],
  [["quality", "control", "summary"], "qcs_ez"],
  [["quality", "control", "specification"], "qcs_ez"],
  [["quality", "overall", "summary"], "qos"],
  [["qos"], "qos"],
];

// The CTD modules whose bare number names a type: 2.3 the quality overall summary, 2.4 the nonclinical overview.
const CTD_MODULE_TYPES: Readonly<Record<string, SpecificDocumentType>> = { "2_3": "qos", "2_4": "nco" };
const MODULE_PREFIX_WORDS: ReadonlySet<string> = new Set(["ctd", "module", "section"]);

// A slug's words with "non" + "clinical" read as one word, so "non-clinical" and "nonclinical" are the same.
function slugWords(slug: string): string[] {
  const words = slug.split("_").filter(Boolean);
  const joined: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i] === "non" && words[i + 1] === "clinical") {
      joined.push("nonclinical");
      i++;
    } else joined.push(words[i]);
  }
  return joined;
}

// The type with its own agent that a slug names loosely, or undefined: a leading CTD/module prefix ("ctd module
// 2.4", "module 2.4.3", "2.4") is set aside, and what remains must begin with a known name. A prefix with nothing
// after it names the type of its module number.
function fuzzyType(slug: string): SpecificDocumentType | undefined {
  const words = slugWords(slug);
  let start = 0;
  while (start < words.length && MODULE_PREFIX_WORDS.has(words[start])) start++;
  const numbers: string[] = [];
  while (start < words.length && /^\d+$/.test(words[start])) numbers.push(words[start++]);
  const rest = words.slice(start);
  if (!rest.length) return numbers.length ? CTD_MODULE_TYPES[numbers.slice(0, 2).join("_")] : undefined;
  const hit = FUZZY_TYPE_NAMES.find(([name]) => name.every((word, index) => rest[index] === word));
  return hit?.[1];
}

// A slug with its alias resolved: a known name for a type with its own agent becomes that type.
function canonicalType(slug: string): string {
  if (Object.hasOwn(DOCUMENT_TYPE_ALIASES, slug)) return DOCUMENT_TYPE_ALIASES[slug];
  return fuzzyType(slug) ?? slug;
}

// The document type of the request. The skill's own `document_type` wins; the caller's `given` is used only when
// the skill names none, and neither is refused for disagreeing with the other: the skill defines the document
// (its sections, sources and wording), so the type it declares is the one the document is.
//
// DECIDED: a skill that names no type (the Builder chat did not set one) is not refused while it has a title. The
// type is then read from the skill's name by the same rules (a title such as "Module 2.4.3 Nonclinical Overview"
// is `nco`), and a name that matches no registered type is its own type, under its slug, so it runs on the `skill`
// app like any other unregistered type. The skill's id is the last resort for a name with no letters or digits.
// Only a skill with no type, no given type, no usable name and no usable id is refused with
// `document_type_required`, rather than guessed.
export function documentTypeFor(skill: Pick<SkillRecord, "document_type"> & Partial<Pick<SkillRecord, "name" | "id">>, given?: string): string {
  const named = documentTypeSlug(skill.document_type) || documentTypeSlug(given);
  if (named) return canonicalType(named);
  const derived = documentTypeSlug(skill.name) || documentTypeSlug(skill.id);
  if (!derived) throw refuse(422, "document_type_required", "The skill names no document type, and none was given.");
  return canonicalType(derived);
}

// The agents' app for a document type: the type's own, pre-registered agent when it has one, else the `skill`
// app, which builds the type its own agent from its skill.
export function agentAppFor(documentType: string): AgentApp {
  const specific = (SPECIFIC_DOCUMENT_TYPES as readonly string[]).includes(documentType);
  return specific ? (documentType as SpecificDocumentType) : SKILL_APP;
}

// --- the principal ----------------------------------------------------------------------------------------------

const PRINCIPAL_CONTEXT = "docgen-agents-principal:";

// DECIDED: the agents get an opaque id for the person, never the e-mail: "u_" and the first 32 hex characters of
// HMAC-SHA256(SESSION_SECRET, "docgen-agents-principal:" + the normalised e-mail). Stable for one person while the
// secret stays, different across people, and within the contract's id rules. Without a secret it is refused
// rather than falling back to the e-mail.
export function agentPrincipalId(secret: string, email: string): string {
  if (!secret) throw refuse(503, "principal_key_missing", "The web has no key for the agents' principal id.");
  const digest = createHmac("sha256", secret)
    .update(PRINCIPAL_CONTEXT + normalizeEmail(email))
    .digest("hex");
  return `u_${digest.slice(0, 32)}`;
}

// --- the sources ------------------------------------------------------------------------------------------------

// fn over items with at most `limit` calls in flight, the results in the items' order.
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// The document's sources: each a well-formed knowledge-layer id, once, in the order chosen, at most
// MAX_DOCUMENT_SOURCES, and each one the catalog holds for this reader. An unknown id is refused by name; none is
// dropped.
export async function checkedSources(docIds: string[], catalog: CatalogLookup): Promise<CatalogSource[]> {
  const unique = [...new Set(docIds.map((id) => id.trim()))];
  const malformed = unique.filter((id) => !SourceDocId.safeParse(id).success);
  if (malformed.length)
    throw refuse(422, "invalid_source", "A source is not a document id.", { count: malformed.length });
  if (unique.length > MAX_DOCUMENT_SOURCES) {
    throw refuse(422, "too_many_sources", `A document takes at most ${MAX_DOCUMENT_SOURCES} sources.`, {
      max: MAX_DOCUMENT_SOURCES,
    });
  }
  const found = await mapLimited(unique, CATALOG_LOOKUP_CONCURRENCY, catalog);
  const unknown = unique.filter((_, index) => !found[index]);
  if (unknown.length) throw refuse(422, "unknown_source", "A source is not in the Library.", { docIds: unknown });
  return found.map((source, index) => ({ doc_id: unique[index], labels: source?.labels ?? [] }));
}

// Each source's catalog labels, trimmed and capped, for a document type that ranks its sources; a source with
// none is left out.
export function sourceLabels(sources: CatalogSource[]): Record<string, string[]> {
  const entries = sources
    .map(
      (source) =>
        [
          source.doc_id,
          source.labels
            .map((label) => label.trim())
            .filter(Boolean)
            .slice(0, MAX_SOURCE_LABELS),
        ] as const,
    )
    .filter(([, labels]) => labels.length);
  return Object.fromEntries(entries);
}

// --- the sections -----------------------------------------------------------------------------------------------

interface Resolved {
  sources: string[];
  note: string;
}

// A simple plural trimmed: a trailing "s" on a word of more than three letters, not "ss" ("reports" -> "report",
// "process" kept). Applied alike to both sides, so an odd stem ("analysis" -> "analysi") still compares equal.
const singular = (word: string): string =>
  word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;

// A declared source or a label as words: lower case, `_` and `-` read as spaces, apostrophes dropped, any other
// punctuation a space, whitespace collapsed and trimmed, each word's simple plural trimmed.
export function normaliseSourceTerm(value: string): string {
  return value
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map(singular)
    .join(" ")
    .replace(/\bnon clinical\b/g, "nonclinical");
}

// The alias table (sourceAliases.ts), its keys and codes normalised once.
const ALIASES: ReadonlyMap<string, string> = new Map(
  Object.entries(SOURCE_ALIASES).map(([phrase, code]) => [normaliseSourceTerm(phrase), normaliseSourceTerm(code)]),
);

// A declared value that names a kind of nonclinical study report by what it studied ("Pivotal GLP repeat-dose
// toxicology study reports", "Bioanalytical (BA) study reports"): it is a report and carries a nonclinical
// qualifier (sourceAliases.ts NONCLINICAL_REPORT_QUALIFIERS), and the word "clinical" is not one of its words.
// Both arguments are already normalised. "study reports" alone carries no qualifier, so this rule leaves it to
// its reviewed alias (sourceAliases.ts), which reads it as nonclinical.
const NONCLINICAL_REPORT_TERM = normaliseSourceTerm(NONCLINICAL_STUDY_REPORT);
function nonclinicalReport(value: string, code: string): boolean {
  if (code !== NONCLINICAL_REPORT_TERM) return false;
  const words = value.split(" ");
  if (!words.includes("report") || words.includes("clinical")) return false;
  return NONCLINICAL_REPORT_QUALIFIERS.some((qualifier) => words.includes(qualifier));
}

// DECIDED (decision 1, revised): whether a declared **Sources:** value names a label. After both are normalised
// (normaliseSourceTerm), they match when (a) they are equal; (b) the label has two or more words and every one of
// them is a word of the declared value ("Nonclinical toxicology study reports" names `nonclinical_study_report`),
// whole words only, so "clinical study report" never names `nonclinical_study_report`; or (c) the whole declared
// value is an alias of the label in the reviewed table (sourceAliases.ts: "Protocol synopsis." names
// `clinical_study_protocol`). A one-word label matches only by (a) or (c), so a long phrase never matches it by
// one shared word.
export function declaredMatchesLabel(declared: string, label: string): boolean {
  const value = normaliseSourceTerm(declared);
  const code = normaliseSourceTerm(label);
  if (!value || !code) return false;
  if (value === code) return true;
  if (ALIASES.get(value) === code) return true;
  if (nonclinicalReport(value, code)) return true;
  const codeWords = code.split(" ");
  if (codeWords.length < 2) return false;
  const words = new Set(value.split(" "));
  return codeWords.every((word) => words.has(word));
}

// The words a declared value uses for what a document is, not which: never enough on their own to name a file.
const GENERIC_WORDS: ReadonlySet<string> = new Set(
  ["source", "document", "doc", "file", "upload", "attached", "uploaded", "relevant", "any", "all", "the", "a", "an", "of", "and", "or", "for", "from", "to", "in", "on", "with"],
);

// A normalised word with "-ies" read as "-y" too ("studies" -> "study"), beyond the simple plural trimmed.
const wordStem = (word: string): string => (word.length > 4 && word.endsWith("ie") ? `${word.slice(0, -2)}y` : word);
const stems = (normalised: string): string[] => normalised.split(" ").filter(Boolean).map(wordStem);

// A sample run's labels for one uploaded file: its name without the extension, as words (normaliseSourceTerm),
// and its kind ("reference", "test-input"). "XR-101_Stability_Study.docx" is "xr 101 stability study".
export function uploadLabels(fileName: string, kind: string): string[] {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return [normaliseSourceTerm(stem), normaliseSourceTerm(kind)].filter(Boolean);
}

// DECIDED (#5): whether a declared **Sources:** value names an uploaded file, by the words of its labels
// (uploadLabels: its name and its kind). After both are normalised (normaliseSourceTerm, "-ies" read as "-y"),
// every word of the declared value but the generic ones (GENERIC_WORDS: "source", "document", ...) is a whole word
// of the labels: "Stability study source document" names "XR-101_Stability_Study.docx". The declared value's
// alias code (sourceAliases.ts) is tried the same way. A value of generic words only names no file.
export function declaredMatchesUpload(declared: string, fileLabel: string): boolean {
  const file = new Set(stems(normaliseSourceTerm(fileLabel)));
  const value = normaliseSourceTerm(declared);
  const terms = [value, ALIASES.get(value) ?? ""].filter(Boolean);
  return terms.some((term) => {
    const words = stems(term).filter((word) => !GENERIC_WORDS.has(word));
    return words.length > 0 && words.every((word) => file.has(word));
  });
}

// The note's list of declared values, each quoted, shortened with "…" to fit `room` characters.
function quotedList(values: string[], room: number): string {
  const list = values.map((value) => `"${value}"`).join(", ");
  return list.length <= room ? list : `${list.slice(0, Math.max(0, room - 1))}…`;
}

// The sentence naming the declared labels that matched none of the document's sources while others did, within
// the contract's note limit. Labels only, never content.
function unmatchedNote(unmatched: string[]): string {
  const sentence = `No source chosen for this document matches the section's declared sources: ${unmatched.join(", ")}.`;
  return sentence.length <= LIMITS.note ? sentence : `${sentence.slice(0, LIMITS.note - 1)}…`;
}

// The sentence for a section none of whose declared values matched, saying what it draws on instead, within the
// contract's note limit.
function noneMatchedNote(values: string[], widened: boolean): string {
  const head = "Declared sources ";
  const tail = widened
    ? " matched none of this document's sources, so it draws on all of them."
    : " matched none of this document's sources, so it has no source.";
  return `${head}${quotedList(values, LIMITS.note - head.length - tail.length)}${tail}`;
}

// DECIDED (decision 1, revised): a section's declared **Sources:** values name document types. The section draws
// on the document's sources carrying a label a declared value matches (declaredMatchesLabel), and on any declared
// value that is itself one of the document's doc_ids (exact, trimmed), in the document's source order. When some
// values match, the section is narrowed to those sources, and the note names the values that matched nothing.
// When none matches, the section draws on `whenNoneMatch` (the document's sources by default, as decision 2 gives
// a section that declares nothing), and the note says what was declared and that nothing matched.
export function resolveDeclaredSources(
  declared: string[],
  documentSources: CatalogSource[],
  whenNoneMatch: string[] = documentSources.map((source) => source.doc_id),
  uploads?: number,
): Resolved {
  const values = declared.map((value) => value.trim()).filter(Boolean);
  const names = (value: string, source: CatalogSource) =>
    value === source.doc_id ||
    source.labels.some((label) => declaredMatchesLabel(value, label)) ||
    (source.upload === true && declaredMatchesUpload(value, source.labels.join(" ")));
  const sources = documentSources
    .filter((source) => values.some((value) => names(value, source)))
    .map((source) => source.doc_id);
  // DECIDED (#5): a sample run with one uploaded file has nothing to choose between, so a note on what the
  // declared values matched is noise there and is left out. Counted by the run's input files (`uploads`), not its
  // text sources: one text file beside a video is two uploads, a lone scanned PDF with no text source is one.
  const single = uploads === 1;
  if (values.length && !sources.length) {
    return { sources: [...whenNoneMatch], note: single ? "" : noneMatchedNote(values, whenNoneMatch.length > 0) };
  }
  const unmatched = values.filter((value) => !documentSources.some((source) => names(value, source)));
  return { sources, note: unmatched.length && !single ? unmatchedNote(unmatched) : "" };
}

function sectionSources(section: ParsedSection, documentSources: CatalogSource[], fallback: string[], uploads?: number): Resolved {
  if (!section.sources.length) return { sources: [...fallback], note: "" };
  return resolveDeclaredSources(section.sources, documentSources, fallback, uploads);
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

// A trigger the skill states as "none" (or "none - always generated") asks for no review.
const NO_TRIGGER = /^none\b/i;

// DECIDED: a section's structured metadata (Skill Studio's SkillSection.metadata, rendered into skill.md as a JSON
// block) is carried as the agents' fields for a drafter: each source_mapping entry's `source` as sourceMapping,
// and human_review_trigger as reviewTrigger. Absent or empty metadata adds nothing.
export function mappingFields(
  metadata: Record<string, unknown> | undefined,
): Pick<SectionPlanInput, "sourceMapping" | "reviewTrigger"> {
  if (!metadata) return {};
  const mappings = Array.isArray(metadata.source_mapping) ? metadata.source_mapping : [];
  const sources = mappings.map((entry) => text((entry as Record<string, unknown> | null)?.source)).filter(Boolean);
  const trigger = text(metadata.human_review_trigger);
  return {
    ...(sources.length ? { sourceMapping: sources } : {}),
    ...(trigger && !NO_TRIGGER.test(trigger) ? { reviewTrigger: trigger } : {}),
  };
}

// What a section whose sub skill cannot be used is written from: its heading alone, without the number.
export function headingOnlyExpectation(heading: string): string {
  const title = heading.replace(/^\s*\d+\.\s*/, "").trim() || "this";
  return `Write the "${title}" section from the named sources only.`;
}

const isEmpty = (section: ParsedSection): boolean =>
  !section.heading.trim() && !section.expectation.trim() && !section.sources.length && !section.mandatoryText?.trim();

// One document section of the skill: as skill.md reads (parseSkill), the id the request sends, and the
// structured metadata stored under the same anchor.
export interface OutlinedSection {
  id: string;
  parsed: ParsedSection;
  metadata?: Record<string, unknown>;
}

// The skill's document sections, read from its skill.md exactly as the Skill Studio parser reads it (lib/skill.ts
// parseSkill): only anchored headings when the skill anchors any, the instruction headings never; the
// **Expectation:**, **Sources:** and **Mandatory text:** labels of each. A section with nothing in it is skipped.
export function skillOutline(skill: SkillRecord): OutlinedSection[] {
  const metadata = sectionMetadataByAnchor(skill);
  return parseSkill(renderMarkdown(skill))
    .sections.filter((section) => !isEmpty(section))
    .map((section, index) => ({
      id: section.id || `section-${index + 1}`,
      parsed: section,
      metadata: metadata.get(section.id),
    }));
}

// What the skill's sections need from the author (lib/sectionKinds.ts sectionNeeds), with the section ids the
// request sends and the skill's structuring questions.
export function authorNeeds(skill: SkillRecord): SectionNeeds {
  const outline = skillOutline(skill).map(({ id, parsed, metadata }) => ({ id, heading: parsed.heading, metadata }));
  return sectionNeeds(outline, skill.structuring_questions);
}

// DECIDED: a section the skill declares wrongly is refused when the request is built, naming the section and
// what is wrong with it in the skill's own key names, never a value; the generate route shows the message. Nothing
// broken is sent, and nothing is guessed: a wrongly declared section is not sent as evidence instead.
function wronglyDeclared(sectionId: string, problems: string[]): HttpError {
  return refuse(
    422,
    "section_declared_wrongly",
    `The skill's section "${sectionId}" is declared wrongly: ${problems.join("; ")}.`,
    { sectionId, problems },
  );
}

// The skill's own name for each request field a section's metadata or skill.md label fills, so a contract-limit
// problem reads in the same keys as the declaration reader's (lib/sectionKinds.ts).
const SKILL_KEYS: Readonly<Record<string, string>> = {
  sourceMapping: "source_mapping",
  reviewTrigger: "human_review_trigger",
  inputKey: "input_key",
  fixedValue: "fixed_value",
  excludeRows: "exclude_rows",
  columnInput: "column_input",
  appliesWhen: "applies_when",
  oneOf: "one_of",
  mandatoryText: "**Mandatory text:**",
  expectation: "**Expectation:**",
  sources: "**Sources:**",
};
const REQUEST_FIELD = new RegExp(`\\b(${Object.keys(SKILL_KEYS).join("|")})\\b`, "g");
const skillKeys = (message: string): string => message.replace(REQUEST_FIELD, (field) => SKILL_KEYS[field]);

// One contract-schema issue of a section, in the skill's key names: the path, and any field the message names.
function contractProblem(issue: { path: PropertyKey[]; message: string }): string {
  const path = issue.path
    .map((part) => (typeof part === "string" ? (SKILL_KEYS[part] ?? part) : String(part)))
    .join(".");
  return `${path || "section"}: ${skillKeys(issue.message)}`;
}

// The problems of the section's skill.md labels for its kind: only evidence and extract sections read sources,
// and only an evidence section takes mandatory text or the drafter's mapping (contract.py _KIND_FIELDS).
function labelProblems(kind: SectionKind, parsed: ParsedSection): string[] {
  const problems: string[] = [];
  if ((kind === "input" || kind === "fixed") && parsed.sources.length)
    problems.push(`a section of kind "${kind}" reads no **Sources:**`);
  if (kind !== "evidence" && parsed.mandatoryText?.trim())
    problems.push(`a section of kind "${kind}" takes no **Mandatory text:**`);
  return problems;
}

// The contract's fields for a section's kind, from its declaration (lib/sectionKinds.ts readSectionDeclaration).
function kindFields(declaration: SectionDeclaration): Partial<SectionPlanInput> {
  const { kind, appliesWhen, ...fields } = declaration;
  const defined = Object.entries(fields).filter(([, value]) => value !== undefined);
  return { kind, ...Object.fromEntries(defined), ...(appliesWhen ? { appliesWhen } : {}) };
}

// DECIDED: a section's kind comes from its metadata (`kind`, and the keys of that kind: lib/sectionKinds.ts). A
// section without `kind` is an evidence section, sent exactly as before kinds were read. An evidence or extract
// section draws on its declared sources (or the fallback); an input or fixed section reads none, so it carries no
// sources. Only an evidence section carries mandatory text and the drafter's mapping fields. Each section is held
// to the contract's per-kind rules here, so a wrongly declared section is refused by its id rather than sent.
export function sectionPlans(
  skill: SkillRecord,
  documentSources: CatalogSource[],
  withoutSources: SectionsWithoutSources = DEFAULT_SECTIONS_WITHOUT_SOURCES,
  subSkills?: SubSkillRoutes,
  // A sample run's input files (GenerationInput.sample.uploads), for its source-matching note.
  uploads?: number,
  // The template's guidance by section id (GenerationInput.templateGuidance).
  guidance?: TemplateGuidance,
): SectionPlanInput[] {
  const fallback = withoutSources === "documentSources" ? documentSources.map((source) => source.doc_id) : [];
  const outline = skillOutline(skill);
  const declared = readOutline(outline.map(({ id, parsed, metadata }) => ({ id, heading: parsed.heading, metadata })));
  return outline.map(({ id, parsed, metadata }, index) => {
    const { declaration, problems } = declared[index];
    problems.push(...labelProblems(declaration.kind, parsed));
    if (problems.length) throw wronglyDeclared(id, problems);
    const sourced = declaration.kind === "evidence" || declaration.kind === "extract";
    const { sources, note: sourceNote } = sourced ? sectionSources(parsed, documentSources, fallback, uploads) : { sources: [], note: "" };
    // A section an orchestration skill hands to a sub skill is written under that sub skill, from its expectation.
    // Its details left the orchestration skill with the handover, so when the sub skill cannot be used the section
    // is written from its heading and the named sources, and the note says so.
    const routing = subSkills?.get(id);
    const routed = routing && "skillId" in routing ? routing : undefined;
    const own = routing && !routed ? parsed.expectation || headingOnlyExpectation(parsed.heading) : parsed.expectation;
    const unresolved = sourced ? withTemplateGuidance(own, guidance?.get(id)) : own;
    // Capped at the contract's limit, so a long source note plus a routing note never refuses the whole request.
    const note = [sourceNote, routing && "note" in routing ? routing.note : ""].filter(Boolean).join(" ").slice(0, LIMITS.note);
    const plan: SectionPlanInput = {
      id,
      heading: parsed.heading,
      expectation: routed ? routed.expectation : unresolved,
      ...(routed ? { skillId: routed.skillId, skillRev: routed.skillRev } : {}),
      ...kindFields(declaration),
      sources,
      ...(note ? { note } : {}),
      ...(declaration.kind === "evidence" && parsed.mandatoryText?.trim()
        ? { mandatoryText: parsed.mandatoryText }
        : {}),
      ...(declaration.kind === "evidence" ? mappingFields(metadata) : {}),
    };
    const checked = SectionPlan.safeParse(plan);
    if (!checked.success) {
      throw wronglyDeclared(id, checked.error.issues.map(contractProblem));
    }
    return plan;
  });
}

// The person's inputs, held to the contract before the request is: at most MAX_INPUTS, each key an id and each
// value at most LIMITS.input characters. Refused with the keys that are wrong, never a value.
export function checkedInputs(inputs: Record<string, string> | undefined): Record<string, string> {
  const entries = Object.entries(inputs ?? {});
  if (entries.length > MAX_INPUTS) {
    throw refuse(422, "too_many_inputs", `A document takes at most ${MAX_INPUTS} inputs.`, { max: MAX_INPUTS });
  }
  const malformed = entries.filter(([key]) => !ContractId.safeParse(key).success).length;
  if (malformed) throw refuse(422, "invalid_input_key", "An input's key is not an id.", { count: malformed });
  const tooLong = entries
    .filter(([, value]) => typeof value !== "string" || value.length > LIMITS.input)
    .map(([key]) => key);
  if (tooLong.length) {
    throw refuse(422, "input_too_long", `An input is longer than ${LIMITS.input} characters.`, {
      keys: tooLong,
      max: LIMITS.input,
    });
  }
  return Object.fromEntries(entries);
}

// --- runs -------------------------------------------------------------------------------------------------------

interface RunSection {
  id: string;
  appliesWhen?: { field: string } | null;
}

// Where a run may not end: cuts[i] is false when a section at i or later depends on one before i.
function allowedCuts(sections: RunSection[]): boolean[] {
  const at = new Map(sections.map((section, index) => [section.id, index]));
  const cuts = sections.map(() => true);
  sections.forEach((section, index) => {
    if (!section.appliesWhen) return;
    const field = at.get(section.appliesWhen.field);
    if (field === undefined || field >= index) {
      throw refuse(422, "condition_out_of_order", "A section depends on a field that does not come before it.");
    }
    for (let cut = field + 1; cut <= index; cut++) cuts[cut] = false;
  });
  return cuts;
}

// The furthest place after `start` where the run may end, within `max` sections, or the end of the outline.
function runEnd(cuts: boolean[], start: number, max: number): number {
  if (cuts.length - start <= max) return cuts.length;
  for (let end = start + max; end > start; end--) if (cuts[end]) return end;
  throw refuse(422, "conditions_span_too_long", `Sections bound by a condition span more than ${max} sections.`);
}

// DECIDED: a long document is generated as consecutive runs of at most `maxPerRun` sections, each run one request
// in the document's order. A section with appliesWhen stays in the same run as the field that governs it, and so
// does every section between them: the contract checks a request's outline on its own (contract.py check_outline
// refuses a condition whose field is not earlier in the same request), so a field in an earlier run would be
// refused. A condition that points forward, or a span bound by conditions longer than maxPerRun, is refused.
export function planRuns<S extends RunSection>(sections: S[], maxPerRun: number = MAX_SECTIONS_PER_RUN): S[][] {
  if (!Number.isInteger(maxPerRun) || maxPerRun < 1) throw new RangeError("maxPerRun must be a positive integer");
  const cuts = allowedCuts(sections);
  const runs: S[][] = [];
  for (let start = 0; start < sections.length;) {
    const end = runEnd(cuts, start, maxPerRun);
    runs.push(sections.slice(start, end));
    start = end;
  }
  return runs;
}

// --- a requested subset -----------------------------------------------------------------------------------------

// `sections` filtered to `requestedIds`, in their skill order, with each kept section's appliesWhen field added
// even when the caller did not ask for it: the contract's outline check (contract.py check_outline, mirrored in
// allowedCuts above) refuses a condition whose field is not earlier in the same request, so a request built from
// only the requested sections would be refused if their governing field were left out. One backward pass is
// enough: a field is always earlier than what depends on it, so by the time the pass reaches the field's own
// position, a later dependant already added it to `keep`, and the field's own condition (if it has one) is
// propagated further back in the same way.
export function requestedSections<S extends RunSection>(sections: S[], requestedIds: ReadonlySet<string>): S[] {
  const keep = new Set(requestedIds);
  for (let i = sections.length - 1; i >= 0; i--) {
    const section = sections[i];
    if (keep.has(section.id) && section.appliesWhen) keep.add(section.appliesWhen.field);
  }
  return sections.filter((section) => keep.has(section.id));
}

// --- the request ------------------------------------------------------------------------------------------------

// One document's generation: the request, and the agents' app that runs it (agentAppFor its documentType). A long
// document's runs (planRuns) each send a copy of the request with that run's sections to the same app.
export interface GenerationPlan {
  request: GenerationRequest;
  appName: AgentApp;
}

// A sample run's sources: its inline sources' ids, in order, each an upload with the labels derived from its file
// (uploadLabels, given as sample.sources), never catalog labels. A section's declared **Sources:** match them as
// declaredMatchesUpload reads them; when none does, resolveDeclaredSources gives the section every source of the
// run with a note saying so.
export function sampleSources(input: Pick<GenerationInput, "sourceDocIds" | "sample">): CatalogSource[] {
  if (input.sourceDocIds.length) {
    throw refuse(422, "sample_takes_no_library_sources", "A sample run reads only the skill's own files.");
  }
  const labels = new Map((input.sample?.sources ?? []).map((source) => [source.doc_id, source.labels]));
  return (input.sample?.inlineSources ?? []).map((source) => ({ doc_id: source.id, labels: [...(labels.get(source.id) ?? [])], upload: true }));
}

export async function buildGenerationRequest(input: GenerationInput): Promise<GenerationPlan> {
  const sample = input.sample;
  // A sample's caller is checked against the skill instead: its owner (a skills creator) or an assigned tester,
  // neither of whom needs docgen.generate or the Library, as a sample reads no Library document.
  if (!sample) checkPrincipal(input.principal);
  checkPublished(input.skill, sample ? { principal: input.principal } : undefined);
  const documentType = documentTypeFor(input.skill, input.documentType);
  const userId = agentPrincipalId(input.principalSecret ?? config().sessionSecret, input.principal.email);
  const sources = sample ? sampleSources(input) : await checkedSources(input.sourceDocIds, input.catalog);
  const allSections = sectionPlans(input.skill, sources, input.sectionsWithoutSources, input.subSkills, sample?.uploads, input.templateGuidance);
  const sections = input.sectionIds ? requestedSections(allSections, new Set(input.sectionIds)) : allSections;
  if (!sections.length) throw refuse(422, "skill_has_no_sections", "The skill has no document sections to generate.");
  const rules = skillInstructions(input.skill.instructions);
  const instructions = authorInstructions(input.authorInstructions);
  const request = checkedRequest({
    contractVersion: CONTRACT_VERSION,
    documentType,
    documentId: input.documentId,
    skillId: input.skill.id,
    skillVersion: input.skill.version,
    principal: { userId, persona: input.principal.persona },
    sections,
    sourceIds: sources.map((source) => source.doc_id),
    // An upload's derived labels are the web's own, for matching declared sources, and are not catalog types.
    sourceLabels: sample ? {} : sourceLabels(sources),
    ...(input.skill.model.trim() ? { model: input.skill.model.trim() } : {}),
    guardrails: input.skill.guardrails,
    ...(rules ? { skillInstructions: rules } : {}),
    ...(instructions ? { instructions } : {}),
    inputs: checkedInputs(input.inputs),
    ...(sample ? { sample: true, inlineSources: sample.inlineSources } : {}),
    correlationId: input.correlationId,
  });
  return { request, appName: agentAppFor(request.documentType) };
}
