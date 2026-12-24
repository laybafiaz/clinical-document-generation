// Scores a skill's definition before a document is drafted from it, and the
// gate that reads the score before a hand-off into SME review. No model
// call anywhere in this module.
//
// Why a weighted score rather than a checklist, which is the reason for
// every constant below: a checklist over N checks answers "how many
// passed", which is the wrong question when the checks cost different
// amounts to get wrong. Three
// pieces, each doing one job: Kelly weights (how much attention a family
// deserves), a Beta posterior lower bound (what a family's pass rate
// supports, scored at its 5th percentile rather than its point estimate),
// and a minimax composite (the lowest weighted average reachable within
// per-family caps, so a gap cannot be averaged away by surrounding
// quality).
import type { Config } from "../config";
import { HttpError } from "../errors";
import type { IntakeState, SkillMessage, SkillRecord } from "../../shared/api/skills";
import { intakeOf } from "./intake";
import { collapseWhitespace, MAX_SCAN, sectionFields, stripChars } from "../../lib/sectionFields";

export { MAX_SCAN };

//: Per-family cap on the stake the minimiser may place, as a multiple of the
//: family's own weight. At 1.0 the composite is the plain weighted mean; as
//: it rises the composite approaches the single worst family. Three lets one
//: bad family dominate without letting it erase everything else.
export const CONCENTRATION = 3.0;

//: The posterior percentile used as a family's score. The 5th: scored at
//: what the evidence supports, not at the point estimate.
export const CREDIBLE_TAIL = 0.05;

//: The composite a definition must reach. Chosen once and held: moving a
//: threshold to admit a particular case is how a gate stops meaning
//: anything.
export const THRESHOLD = 0.83;

export interface FamilyPrior {
  family: string;
  alpha: number;
  beta: number;
  precision: number;
  costRatio: number;
  basis: string;
}

// Lentz's method for the continued fraction of the incomplete beta. The
// iteration ceiling and the convergence tolerance are the standard values
// for this algorithm.
function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-30;
  const qab = a + b;
  const qap = a + 1.0;
  const qam = a - 1.0;
  let c = 1.0;
  let d = 1.0 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1.0 / d;
  let h = d;
  for (let m = 1; m < 300; m += 1) {
    const m2 = 2 * m;
    let numerator = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1.0 + numerator * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1.0 + numerator / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1.0 / d;
    h *= d * c;
    numerator = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1.0 + numerator * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1.0 + numerator / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1.0 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1.0) < 3.0e-15) break;
  }
  return h;
}

// Log-gamma (Lanczos approximation, g=7, n=9, standard coefficients).
const LANCZOS_G = 7;
const LANCZOS_COEFFICIENTS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

function logGamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  const x = z - 1;
  let a = LANCZOS_COEFFICIENTS[0];
  const t = x + LANCZOS_G + 0.5;
  for (let i = 1; i < LANCZOS_G + 2; i += 1) a += LANCZOS_COEFFICIENTS[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

// `I_x(a, b)` - the CDF of a Beta(a, b) at `x`.
export function regularisedIncompleteBeta(a: number, b: number, x: number): number {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return 1.0;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  if (x < (a + 1.0) / (a + b + 2.0)) return (front * betaContinuedFraction(a, b, x)) / a;
  return 1.0 - (front * betaContinuedFraction(b, a, 1.0 - x)) / b;
}

// The value `q` with `P(X <= q) = tail` for `X ~ Beta(a, b)`. Bisection
// rather than a closed form, 60 halvings.
export function betaQuantile(a: number, b: number, tail: number): number {
  let low = 0.0;
  let high = 1.0;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2.0;
    if (regularisedIncompleteBeta(a, b, mid) < tail) low = mid;
    else high = mid;
  }
  return (low + high) / 2.0;
}

// `(b*p - q) / b`, floored at zero: a negative Kelly answer means "give this
// family no weight", not "weight it backwards and reward its failures".
export function kellyFraction(precision: number, costRatio: number): number {
  if (costRatio <= 0.0) return 0.0;
  const edge = costRatio * precision - (1.0 - precision);
  return Math.max(0.0, edge / costRatio);
}

// Attention weights over the families, normalised to a unit stake.
export function kellyWeights(priors: readonly FamilyPrior[]): Record<string, number> {
  const raw: Record<string, number> = {};
  for (const prior of priors) raw[prior.family] = kellyFraction(prior.precision, prior.costRatio) * prior.costRatio;
  const families = Object.keys(raw);
  const total = families.reduce((sum, family) => sum + raw[family], 0);
  if (total <= 0.0) {
    // No family has an edge. Rather than divide by zero or invent one,
    // spread evenly and let the score speak for itself.
    const share = families.length ? 1.0 / families.length : 0.0;
    const out: Record<string, number> = {};
    for (const family of families) out[family] = share;
    return out;
  }
  const out: Record<string, number> = {};
  for (const family of families) out[family] = raw[family] / total;
  return out;
}

// The lowest weighted score an adversary can reach within the caps: pour as
// much weight as the cap allows onto the worst family, then the next worst,
// until the unit stake is spent.
export function securityLevel(scores: Record<string, number>, weights: Record<string, number>, concentration: number = CONCENTRATION): number {
  const families = Object.keys(scores);
  if (!families.length) return 0.0;
  const caps: Record<string, number> = {};
  for (const family of families) caps[family] = concentration * (weights[family] ?? 0.0);
  const capTotal = families.reduce((sum, family) => sum + caps[family], 0);
  if (capTotal <= 0.0) return Math.min(...families.map((family) => scores[family]));
  let remaining = 1.0;
  let total = 0.0;
  const worstFirst = [...families].sort((x, y) => scores[x] - scores[y]);
  for (const family of worstFirst) {
    const take = Math.min(caps[family], remaining);
    total += take * scores[family];
    remaining -= take;
    if (remaining <= 1e-12) break;
  }
  if (remaining > 1e-12) {
    // The caps could not absorb the whole stake, which happens only if
    // concentration < 1. Spend what is left on the best family, which is
    // the adversary's worst option and so the honest completion.
    const best = families.reduce((a, b) => (scores[a] >= scores[b] ? a : b));
    total += remaining * scores[best];
  }
  return total;
}

export const PRIORS: readonly FamilyPrior[] = [
  {
    family: "structure",
    alpha: 30.0,
    beta: 1.0,
    precision: 0.97,
    costRatio: 24.0,
    basis:
      "an answer about the section set that the skill infers instead of asking is not one comment on one sentence - it is a reshape: sections appear or merge, a sentence that has exactly one home is duplicated or lost, and downstream table numbers shift",
  },
  {
    family: "coverage",
    alpha: 30.0,
    beta: 1.0,
    precision: 0.97,
    costRatio: 20.0,
    basis: "a section with no stated expectation is improvised by the generator and caught only by reading the draft",
  },
  {
    family: "sourcing",
    alpha: 30.0,
    beta: 1.0,
    precision: 0.95,
    costRatio: 12.0,
    basis: "a section that does not name its allowed sources produces claims nobody can trace, which is a comment per claim",
  },
  {
    family: "verbatim",
    alpha: 29.0,
    beta: 1.0,
    precision: 0.92,
    costRatio: 9.0,
    basis: "a paraphrase of a sentence that must appear unchanged is a different sentence",
  },
  {
    family: "fallback",
    alpha: 28.0,
    beta: 1.0,
    precision: 0.90,
    costRatio: 8.0,
    basis: "a missing 'if the source is absent' rule surfaces only when a source is absent, which is late and study-specific",
  },
] as const;

//: Families that hold the gate shut on their own. A score cannot buy past either.
export const DISQUALIFYING = ["coverage", "structure"] as const;

//: The creator's own placeholder wording. A substring test rather than a
//: bracket-matching pattern.
const UNSPECIFIED_PHRASE = "not yet specified";

//: Unambiguous non-answers. Each must be the whole field rather than a prefix.
const STUB_WORDS = new Set(["tbd", "todo", "n/a", "na", "none", "pending"]);

const STUB_PHRASES = new Set(["omit this section", "omit the section", "skip this section", "skip the section"]);

// A field that names itself as unfilled rather than saying anything.
export function isStubMarker(text: string): boolean {
  const collapsed = collapseWhitespace(text)
    .replace(/[.;]+$/, "")
    .trim()
    .toLowerCase();
  return STUB_WORDS.has(collapsed) || STUB_PHRASES.has(collapsed);
}

//: "Content for Brief Summary." - the field's own name, a preposition, and
//: the heading. Bounded by length, because the same opening begins real
//: sentences.
const STUB_SHAPE = /^\s*(?:content|details?|text|information|expectation)s?\s+(?:for|of|about)\b/i;

//: A run of quoted text long enough to be a mandatory sentence rather than a
//: word in quotes.
const QUOTED_SOURCE = "['\"]([^'\"]{20,})['\"]";

//: A stub is terse by nature. Past this many words the field carries a clause.
const STUB_MAX_WORDS = 6;

//: Words that carry no instruction, so they cannot turn a restatement of the
//: heading into an expectation.
const EMPTY_WORDS = new Set(
  "a an and are as at be by data details finding findings for from in including information its of on or relating related results section the their this to with covering describe description content text".split(
    " ",
  ),
);

//: Below this a field cannot carry an expectation, a source list or a rule.
const MIN_WORDS = 6;

//: How many sections must share one sentence before it is boilerplate rather
//: than a rule two sections genuinely have in common.
const BOILERPLATE_AT = 3;

//: Words that are scaffolding in a structuring question rather than its subject.
const QUESTION_NOISE = new Set(
  "a an the or and of in for to be is are should would could section sections subsection subsections included include one two combined separate combine type reports report".split(
    " ",
  ),
);

//: Guards the same cost on the other axis: a skill with an implausible
//: number of sections. Past it the skill is refused rather than assessed in
//: part.
export const MAX_SECTIONS = 2_000;

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => stripChars(word, "().,:;?-—–")),
  );
}

function subject(question: string): Set<string> {
  const result = new Set<string>();
  for (const word of words(question)) if (word && !QUESTION_NOISE.has(word)) result.add(word);
  return result;
}

function isSubset(small: Set<string>, big: Set<string>): boolean {
  for (const item of small) if (!big.has(item)) return false;
  return true;
}

// Whether a non-empty field is one of the shapes that answers nothing.
export function isStub(text: string): boolean {
  if (isStubMarker(text)) return true;
  return STUB_SHAPE.test(text) && text.split(/\s+/).filter(Boolean).length <= STUB_MAX_WORDS;
}

// A field that is present and is not one of the non-answer shapes.
function saysSomething(value: string): boolean {
  const text = value.trim();
  return Boolean(text) && !isStub(text);
}

// Whether a field says something the heading does not. Distinct words, not
// occurrences: a section whose whole body was one token repeated sixty
// thousand times must not clear the bar.
function substantive(name: string, value: string): boolean {
  const text = value.trim();
  if (!text || text.toLowerCase().includes(UNSPECIFIED_PHRASE) || isStub(text)) return false;
  if (text.split(/\s+/).filter(Boolean).length < MIN_WORDS) return false;
  const titleWords = new Set(
    name
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => stripChars(word, "().,")),
  );
  const said = new Set<string>();
  for (const raw of text.toLowerCase().split(/\s+/)) {
    if (!raw) continue;
    const stripped = stripChars(raw, "().,");
    if (stripped && !EMPTY_WORDS.has(stripped)) said.add(stripped);
  }
  let distinct = 0;
  for (const word of said) if (!titleWords.has(word)) distinct += 1;
  return distinct >= 4;
}

interface ParsedSection {
  name: string;
  expectation: string;
  sources: string;
  fallback: string;
}

export interface SectionInput {
  name?: string;
  content?: string;
}

// Read the authoritative structured sections, not the rendered markdown.
function parseSections(sections: readonly SectionInput[]): ParsedSection[] {
  const parsed: ParsedSection[] = [];
  for (const item of sections.slice(0, MAX_SECTIONS)) {
    // An unlabelled section's whole prose is its expectation (lib/sectionFields.ts).
    parsed.push({ name: (item.name ?? "").trim(), ...sectionFields(item.content ?? "") });
  }
  return parsed;
}

// One sentence standing as the expectation of several sections describes none.
function boilerplate(parsed: readonly ParsedSection[]): Set<string> {
  const counts = new Map<string, number>();
  for (const section of parsed) {
    const key = collapseWhitespace(section.expectation.toLowerCase());
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const [text, count] of counts) if (count >= BOILERPLATE_AT) out.add(text);
  return out;
}

export interface Gap {
  family: string;
  where: string;
  detail: string;
}

export interface Readiness {
  score: number;
  threshold: number;
  opened: boolean;
  families: Record<string, { passed: number; total: number }>;
  gaps: Gap[];
  sections: number;
}

// Collects the checks as they run, so each check group stays a short function.
class Tally {
  counts: Record<string, [number, number]> = {};
  gaps: Gap[] = [];

  constructor(priors: readonly FamilyPrior[]) {
    for (const prior of priors) this.counts[prior.family] = [0, 0];
  }

  record(family: string, ok: boolean, where: string, detail: string): void {
    const counts = this.counts[family];
    if (!counts) return;
    counts[1] += 1;
    if (ok) counts[0] += 1;
    else this.gaps.push({ family, where, detail });
  }

  activeFamilies(): Record<string, { passed: number; total: number }> {
    const out: Record<string, { passed: number; total: number }> = {};
    for (const [family, [passed, total]] of Object.entries(this.counts)) if (total) out[family] = { passed, total };
    return out;
  }
}

// A skill that names no sections is the least ready thing there is. Without
// this it scored as the *most* ready: every per-section check is skipped,
// nothing left can fail, and the composite comes out high. A check that
// cannot run is not a check that passed.
function noSections(threshold: number): Readiness {
  return {
    score: 0.0,
    threshold,
    opened: false,
    families: { coverage: { passed: 0, total: 1 } },
    gaps: [
      {
        family: "coverage",
        where: "the skill as a whole",
        detail: "no sections are defined, so there is nothing for a generator to draft against and nothing for a reviewer to read it against",
      },
    ],
    sections: 0,
  };
}

// Per-section checks: coverage, sourcing, fallback.
function checkSections(tally: Tally, parsed: readonly ParsedSection[]): void {
  const echoed = boilerplate(parsed);
  parsed.forEach((section, index0) => {
    const index = index0 + 1;
    const where = section.name ? `${index}. ${section.name}` : `section ${index}`;
    const repeated = echoed.has(collapseWhitespace(section.expectation.toLowerCase()));
    tally.record(
      "coverage",
      substantive(section.name, section.expectation) && !repeated,
      where,
      "no usable expectation: it is empty, a stub, a restatement of the heading, or one sentence repeated across sections - the generator will improvise this section",
    );
    tally.record("sourcing", saysSomething(section.sources), where, "does not name the sources allowed for this section");
    tally.record("fallback", saysSomething(section.fallback), where, "does not say what to do when the source is absent");
  });
}

// Whether the skill carries the questions that decide which sections exist.
function checkStructure(tally: Tally, parsed: readonly ParsedSection[], mustAsk: Iterable<string>, instructions: string): void {
  const rules = words(instructions);
  const statedInSections = parsed.map((section) => words(section.expectation));
  for (const question of mustAsk) {
    const subj = subject(question);
    const carried = subj.size > 0 && (isSubset(subj, rules) || statedInSections.some((said) => isSubset(subj, said)));
    tally.record(
      "structure",
      carried,
      question,
      "the skill does not carry this structuring question, so the generator will infer the section set from the packet instead of asking - and the owner's rule is that the author decides",
    );
  }
}

// Wording that must appear unchanged belongs in its own field.
function checkVerbatim(tally: Tally, parsed: readonly ParsedSection[], verbatimText: string): void {
  const joined = parsed.map((section) => section.expectation).join(" ");
  const quoted = [...joined.matchAll(new RegExp(QUOTED_SOURCE, "g"))];
  tally.record(
    "verbatim",
    Boolean(verbatimText.trim()) || quoted.length === 0,
    "verbatim_text",
    "wording that must appear unchanged is not carried in verbatim_text; a paraphrase of a mandatory sentence is a different sentence",
  );
}

// Beta lower bound per active family, combined by the minimax composite.
function composite(tally: Tally, priors: readonly FamilyPrior[]): number {
  const lowerBounds: Record<string, number> = {};
  for (const prior of priors) {
    const [passed, total] = tally.counts[prior.family];
    if (total) lowerBounds[prior.family] = betaQuantile(prior.alpha + passed, prior.beta + (total - passed), CREDIBLE_TAIL);
  }
  const families = Object.keys(lowerBounds);
  if (!families.length) return 0.0;
  const active = priors.filter((prior) => families.includes(prior.family));
  return securityLevel(lowerBounds, kellyWeights(active), CONCENTRATION);
}

export interface AssessOptions {
  instructions?: string;
  verbatimText?: string;
  mustAsk?: Iterable<string>;
  priors?: readonly FamilyPrior[];
  threshold?: number;
}

// Score a skill and name every gap that will return as a review comment.
//
// `mustAsk` are the questions whose answers decide which sections exist and
// which the document owner has said must never be inferred. Supplying none
// leaves the `structure` family inactive - deliberately, because this
// instrument can only look for questions it has been told exist.
export function assess(sections: readonly SectionInput[], options: AssessOptions = {}): Readiness {
  const { instructions = "", verbatimText = "", mustAsk = [], priors = PRIORS, threshold = THRESHOLD } = options;
  const declared = sections.length;
  const parsed = parseSections(sections);
  if (!parsed.length) return noSections(threshold);

  const tally = new Tally(priors);
  if (declared > parsed.length) {
    // Coverage is disqualifying, so this refuses whatever the assessed part
    // scores. The sections past the cap are unassessed, not assessed clean.
    tally.record(
      "coverage",
      false,
      "the skill as a whole",
      `${declared} sections are defined and the gate assesses at most ${MAX_SECTIONS}; the ${declared - parsed.length} beyond that were not checked and would still be generated`,
    );
  }
  checkSections(tally, parsed);
  checkStructure(tally, parsed, mustAsk, instructions);
  checkVerbatim(tally, parsed, verbatimText);

  const score = composite(tally, priors);
  const disqualified = tally.gaps.some((gap) => (DISQUALIFYING as readonly string[]).includes(gap.family));
  return {
    score,
    threshold,
    opened: score >= threshold && !disqualified,
    families: tally.activeFamilies(),
    gaps: tally.gaps,
    sections: declared,
  };
}

export function summaryFor(readiness: Readiness): string {
  const verdict = readiness.opened ? "ready to draft" : "not ready to draft";
  return `${readiness.score.toFixed(3)} against ${readiness.threshold.toFixed(2)} - ${verdict}; ${readiness.gaps.length} gap(s) across ${readiness.sections} section(s)`;
}

export interface ReadinessReport {
  score: number;
  threshold: number;
  ready: boolean;
  sections: number;
  gap_count: number;
  families: Record<string, { passed: number; total: number }>;
  gaps: Gap[];
  summary: string;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function toReport(readiness: Readiness): ReadinessReport {
  return {
    score: round4(readiness.score),
    threshold: readiness.threshold,
    ready: readiness.opened,
    sections: readiness.sections,
    gap_count: readiness.gaps.length,
    families: readiness.families,
    gaps: readiness.gaps,
    summary: summaryFor(readiness),
  };
}

//: The intake family: the intake items that must be settled before SME review
//: (skills/intake.ts intakeOf: required "for_submit" or "always"). Disqualifying like coverage and
//: structure, and outside the composite: an item is a decision the colleague
//: has or has not made, not a pass rate to estimate, so it carries no prior
//: and leaves every other family's weight unchanged.
export const INTAKE_FAMILY = "intake";

// One gap per intake item that still holds submission, named by its label.
// The items that hold submission, and the outline while its mapping to the Word template waits for the colleague's
// Accept (lib/intake.ts): a proposed outline is a section or heading the template export would leave unplaced.
export function intakeGaps(state: IntakeState): { passed: number; total: number; gaps: Gap[] } {
  // An outline waiting for its template mapping's Accept holds review too (it is an "always" item, so open_for_submit
  // already lists it; the check stays explicit for the mapping).
  const mapping = (item: IntakeState["items"][number]) => item.id === "outline" && item.status === "proposed";
  const holds = (item: IntakeState["items"][number]) => (item.required === "for_submit" || item.required === "always") && item.status !== "not_applicable";
  const items = state.items.filter((item) => holds(item) || mapping(item));
  const open = items.filter((item) => state.open_for_submit.includes(item.id) || mapping(item));
  const gaps = open.map((item) => ({
    family: INTAKE_FAMILY,
    where: item.label,
    detail: `${item.why_it_matters}${item.value_summary ? ` Still open: ${item.value_summary}.` : ""}`,
  }));
  return { passed: items.length - open.length, total: items.length, gaps };
}

// The intake family added to an assessment: counted, its gaps listed, and the
// gate shut while any of them is open. The score is the composite's alone.
export function withIntake(readiness: Readiness, state: IntakeState): Readiness {
  const { passed, total, gaps } = intakeGaps(state);
  if (!total) return readiness;
  return {
    ...readiness,
    opened: readiness.opened && gaps.length === 0,
    families: { ...readiness.families, [INTAKE_FAMILY]: { passed, total } },
    gaps: [...readiness.gaps, ...gaps],
  };
}

// Score one skill, reading the structured sections the service treats as
// authoritative, with the intake items that must be settled before review.
// `messages` is the skill's chat, read as the page reads it (a prompt the
// latest reply holds for the colleague's yes keeps "what the author supplies"
// open), so the report, the page and the gate agree.
export function readinessOf(skill: SkillRecord, messages: readonly SkillMessage[] = []): ReadinessReport {
  const assessed = assess(skill.sections, {
    instructions: skill.instructions,
    verbatimText: skill.verbatim_text,
    mustAsk: skill.structuring_questions,
  });
  return toReport(withIntake(assessed, intakeOf(skill, messages)));
}

// Gate the hand-off into SME review on the readiness score. That is where
// the cost lands: a reviewer reading a document whose skill left sections
// unspecified is reading the generator's improvisations, not the author's
// work.
//
// Two parts. The intake family always blocks: an open item needed before
// review is a decision the colleague has not made yet (a template or "this
// type has no template", must-not-do rules, a rule and sources per section,
// what the author supplies, and what the skill writes, its purpose, its
// sections and its name), and the Skill Studio shows those items, with the
// actions that settle them, where review starts. A sub skill is never held to
// a template, an output file or an input file (skills/intake.ts). The definition families (the score)
// stay advisory until the config's readinessEnforced flag
// (DOCGEN_READINESS_ENFORCE) is set - whether a running pipeline starts
// blocking on a newly added score is that pipeline's decision.
//
// A review round starts in two places: assigning SMEs to a draft (the usual
// route) and resubmitting a returned draft that kept its SMEs. Both call
// this, so neither is a way around the other.
//
// An open intake item is named in the message and listed by id in the
// error's details (`intake`), so the page can point at the item to settle.
// Called after the route's own status check, so a skill that is not a draft
// is refused as before.
export function requireReadyForReview(config: Config, skill: SkillRecord, messages: readonly SkillMessage[]): void {
  const report = readinessOf(skill, messages);
  if (report.ready) return;
  const intake = report.gaps.filter((gap) => gap.family === INTAKE_FAMILY).map((gap) => gap.where);
  if (intake.length) {
    const items = intakeOf(skill, messages).open_for_submit;
    throw new HttpError(409, "not_ready", `Skill is not ready for review: ${report.summary}. Still to settle: ${intake.join(", ")}.`, { intake: items });
  }
  if (config.readinessEnforced) throw new HttpError(409, "not_ready", `Skill is not ready for review: ${report.summary}.`);
}
