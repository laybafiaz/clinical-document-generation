// The pure side of the compare view (SkillIterationCompare.tsx): which documents a viewer may compare, two test
// documents' sections aligned by section id, a paragraph-level diff, citations and sources, why a section changed, the
// run context of each side, and a test document against the skill's output example by heading. No I/O, no React.
import { skillRoleOf } from "@/lib/skillRole";
import { headingKey, readSampleUnits, sourceLabel, unitHeading, type SampleUnit } from "@/lib/sampleRun";
import type { SkillIteration } from "@/lib/skillOptimize";

// --- who may compare what -----------------------------------------------------------------------------------------

const norm = (value: string | undefined): string => (value ?? "").trim().toLowerCase();

// The tester who generated a document, by address; "" on the creator's own runs (server/skills/sample.ts ownRun).
export const testerOf = (item: Pick<SkillIteration, "generated_by_email">): string => norm(item.generated_by_email);

// Whether a tester generated the document: it names their address, or, on an older run, only their name
// (server/skills/access.ts generatedByTester reads both). The creator's own runs name neither.
export const byTester = (item: Pick<SkillIteration, "generated_by_email" | "generated_by">): boolean => testerOf(item) !== "" || norm(item.generated_by) !== "";

export interface Viewer {
  email?: string;
  name?: string;
}

// "owner": the skill's owner. "tester": anyone else with an address; they see only documents they generated. "nobody": no
// address to name, so nothing is shown (never the creator's runs).
export type CompareRole = "owner" | "tester" | "nobody";

// The role the compare view acts in: decided by the viewer's address against the skill's owner (as the sources editor
// does), never by which documents are present. The server already sends a tester only their own documents (access.ts
// iterationVisibleToTester); the view repeats it so it never shows more than that.
// The owner rule is the server's (lib/skillRole.ts skillRoleOf): the owner is the owner even when also listed as a tester.
export function compareRole(ownerEmail: string | undefined, viewer: Viewer | undefined): CompareRole {
  const me = norm(viewer?.email);
  if (!me) return "nobody";
  return skillRoleOf({ owner: ownerEmail }, { email: me, persona: "" }) === "owner" ? "owner" : "tester";
}

// Whether the viewer generated the document: by address, or, when it carries only a name (an older run), by name, as
// the server decides it (server/skills/access.ts generatedByTester).
export function generatedByViewer(item: Pick<SkillIteration, "generated_by_email" | "generated_by">, viewer: Viewer | undefined): boolean {
  const me = norm(viewer?.email);
  if (!me) return false;
  if (testerOf(item)) return testerOf(item) === me;
  const name = norm(viewer?.name);
  return name !== "" && norm(item.generated_by) === name;
}

// The documents the viewer may compare: the owner's every document; a tester's own only; nobody's none. A tester never
// sees the creator's run, so nothing here widens a tester's list.
export function comparable(iterations: readonly SkillIteration[], role: CompareRole, viewer: Viewer | undefined): SkillIteration[] {
  if (role === "owner") return [...iterations];
  if (role === "nobody") return [];
  return iterations.filter((item) => generatedByViewer(item, viewer));
}

// The owner's own runs, and the testers' runs the owner may set beside them (one direction: the owner's run on the
// left, a tester's on the right).
export const creatorRuns = (iterations: readonly SkillIteration[]): SkillIteration[] => iterations.filter((item) => !byTester(item));
export const testerRuns = (iterations: readonly SkillIteration[]): SkillIteration[] => iterations.filter(byTester);

// Whether the owner's "tester against creator" pairing can be offered: both kinds of run exist.
export const canPairTesters = (iterations: readonly SkillIteration[], role: CompareRole): boolean =>
  role === "owner" && creatorRuns(iterations).length > 0 && testerRuns(iterations).length > 0;

// --- units and modes ----------------------------------------------------------------------------------------------

export const unitsOf = (item: SkillIteration | undefined): SampleUnit[] => readSampleUnits(item?.units);

// Whether two documents can be compared by section: both were written as sections by the document agents. A
// document the model wrote in one call has no units, and keeps the text compare.
export const sectionsComparable = (left: SkillIteration | undefined, right: SkillIteration | undefined): boolean =>
  unitsOf(left).length > 0 && unitsOf(right).length > 0;

// --- paragraphs ---------------------------------------------------------------------------------------------------

export interface DiffPart {
  kind: "same" | "added" | "removed";
  text: string;
}

export const paragraphsOf = (text: string): string[] =>
  text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);

// A paragraph-level diff of two texts (longest common subsequence over their paragraphs): what stayed, what the
// right side added and what it removed, in reading order. A paragraph changed in place is one removed and one added.
export function paragraphDiff(before: string, after: string): DiffPart[] {
  const a = paragraphsOf(before);
  const b = paragraphsOf(after);
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      parts.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) parts.push({ kind: "removed", text: a[i++] });
    else parts.push({ kind: "added", text: b[j++] });
  }
  for (; i < a.length; i++) parts.push({ kind: "removed", text: a[i] });
  for (; j < b.length; j++) parts.push({ kind: "added", text: b[j] });
  return parts;
}

export const diffChanged = (parts: readonly DiffPart[]): boolean => parts.some((part) => part.kind !== "same");

// --- run context --------------------------------------------------------------------------------------------------

export interface RunContext {
  // The skill version the document was written for (`generated_for`), "" on older rows.
  skillVersion: string;
  // The conduct prompt version of a model-written document, or "Document agents" for a document the agents wrote.
  promptVersion: string;
  model: string;
  answers: Record<string, string>;
  structuringAnswers: Record<string, string>;
  inputFiles: string[];
  // The input documents the run was told to read, when it was given a choice; [] when it read all of them.
  selection: string[];
  testCase: string;
  author: string;
  createdAt: string;
}

const generatedFor = (item: SkillIteration): string => String((item as { generated_for?: string }).generated_for ?? "").trim();

export function runContext(item: SkillIteration | undefined, creator = "the creator"): RunContext {
  const tester = item ? byTester(item) : false;
  return {
    skillVersion: item ? generatedFor(item) : "",
    promptVersion: item?.prompt_version || (item?.engine === "agents" ? "Document agents" : ""),
    model: (item?.model ?? "").trim(),
    answers: { ...(item?.answers ?? {}) },
    structuringAnswers: { ...(item?.structuring_answers ?? {}) },
    inputFiles: [...(item?.input_files ?? [])],
    selection: [...(item?.input_selection ?? [])],
    testCase: (item?.test_inputs ?? "").trim(),
    author: tester ? (item?.generated_by || item?.generated_by_email || "a tester") : creator,
    createdAt: item?.created_at ?? "",
  };
}

const recordKey = (record: Readonly<Record<string, string>>): string => JSON.stringify(Object.entries(record).sort(([x], [y]) => x.localeCompare(y)));
const listKey = (list: readonly string[]): string => JSON.stringify([...list].sort());

// The context fields that differ between two documents, for marking them.
export function contextDifferences(left: RunContext, right: RunContext): Set<keyof RunContext> {
  const differing = new Set<keyof RunContext>();
  if (left.skillVersion !== right.skillVersion) differing.add("skillVersion");
  if (left.promptVersion !== right.promptVersion) differing.add("promptVersion");
  if (left.model !== right.model) differing.add("model");
  if (recordKey(left.answers) !== recordKey(right.answers)) differing.add("answers");
  if (recordKey(left.structuringAnswers) !== recordKey(right.structuringAnswers)) differing.add("structuringAnswers");
  if (listKey(left.inputFiles) !== listKey(right.inputFiles)) differing.add("inputFiles");
  if (listKey(left.selection) !== listKey(right.selection)) differing.add("selection");
  if (left.testCase !== right.testCase) differing.add("testCase");
  return differing;
}

// The keys whose answer differs between two documents, from either answers or the structuring answers.
export function changedAnswerKeys(left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>): string[] {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].filter((key) => (left[key] ?? "").trim() !== (right[key] ?? "").trim()).sort();
}

// The input documents that differ between two documents' records: a file on one side only, or replaced (its stored
// revision changed). Falls back to the file names when a document has no record (an older run).
export function changedInputFiles(left: SkillIteration, right: SkillIteration): string[] {
  const recordOf = (item: SkillIteration) => (item as { input_record?: { id: string; file_id: string }[] }).input_record;
  const a = recordOf(left);
  const b = recordOf(right);
  if (a && b) {
    const byId = (list: { id: string; file_id: string }[]) => new Map(list.map((entry) => [entry.id, entry.file_id]));
    const x = byId(a);
    const y = byId(b);
    return [...new Set([...x.keys(), ...y.keys()])].filter((id) => x.get(id) !== y.get(id)).map((id) => sourceLabel(id)).sort();
  }
  const leftFiles = left.input_files ?? [];
  const rightFiles = right.input_files ?? [];
  const names = new Set([...leftFiles, ...rightFiles]);
  return [...names].filter((name) => leftFiles.includes(name) !== rightFiles.includes(name)).sort();
}

// What changed for every section at once between two documents: the same words the test panel uses for a document
// against the skill (server/skills/sample.ts sampleChanges skillWide).
export function skillWideReasons(left: SkillIteration, right: SkillIteration): string[] {
  const reasons: string[] = [];
  const resolved = (item: SkillIteration) => [(item.rules ?? "").trim(), (item.guardrails ?? "").trim()];
  if (JSON.stringify(resolved(left)) !== JSON.stringify(resolved(right))) reasons.push("The skill's rules or guardrails changed.");
  if ((left.model ?? "").trim() !== (right.model ?? "").trim()) reasons.push("The skill's model changed.");
  if (changedInputFiles(left, right).length || listKey(left.input_selection ?? []) !== listKey(right.input_selection ?? [])) {
    reasons.push("The input documents changed.");
  }
  return reasons;
}

// --- sections, aligned by id --------------------------------------------------------------------------------------

export type SectionState = "changed" | "unchanged" | "added" | "removed";

export interface CitationChange {
  added: string[];
  removed: string[];
}

export interface SectionRow {
  sectionId: string;
  heading: string;
  left?: SampleUnit;
  right?: SampleUnit;
  state: SectionState;
  // "Filled, cited" to "Needs an author"; null when the status is the same or the section is on one side only.
  statusChange: { from: SampleUnit["status"]; to: SampleUnit["status"] } | null;
  diff: DiffPart[];
  citations: CitationChange;
  // The files each side drew on, by name.
  sourcesLeft: string[];
  sourcesRight: string[];
  reasons: string[];
}

const citationLabel = (citation: SampleUnit["citations"][number]): string => {
  const file = sourceLabel(citation.sourceId);
  return citation.locator ? `${file}, ${citation.locator}` : file;
};
const citationLabels = (unit: SampleUnit | undefined): string[] => (unit ? unit.citations.map(citationLabel) : []);

export function citationChange(left: SampleUnit | undefined, right: SampleUnit | undefined): CitationChange {
  const before = citationLabels(left);
  const after = citationLabels(right);
  return { added: after.filter((label) => !before.includes(label)), removed: before.filter((label) => !after.includes(label)) };
}

// The files a section drew on (cited at least once); when it cited none, the files it was allowed to draw on.
export function sourcesUsed(unit: SampleUnit | undefined): string[] {
  if (!unit) return [];
  const cited = [...new Set(unit.citations.map((citation) => sourceLabel(citation.sourceId)))];
  return cited.length ? cited : unit.sources.map((id) => sourceLabel(id));
}

// The section ids of both sides in one order: the right side's order, with a section only the left has placed after
// the section that preceded it on the left (or first, when it was first).
export function alignedIds(left: readonly SampleUnit[], right: readonly SampleUnit[]): string[] {
  const order = right.map((unit) => unit.sectionId);
  left.forEach((unit, index) => {
    if (order.includes(unit.sectionId)) return;
    const before = left[index - 1]?.sectionId;
    const at = before === undefined ? -1 : order.indexOf(before);
    order.splice(at + 1, 0, unit.sectionId);
  });
  return order;
}

const sameStatus = (left: SampleUnit, right: SampleUnit): boolean => left.status === right.status;

// Which document is the later one, from their creation times; "unknown" when either has none or they are equal. The
// owner's pairing puts the owner's run on the left, and it may be the newer one.
export type RunOrder = "right-newer" | "left-newer" | "unknown";

export function runOrder(left: Pick<SkillIteration, "created_at">, right: Pick<SkillIteration, "created_at">): RunOrder {
  const a = Date.parse(left.created_at ?? "");
  const b = Date.parse(right.created_at ?? "");
  if (Number.isNaN(a) || Number.isNaN(b) || a === b) return "unknown";
  return b > a ? "right-newer" : "left-newer";
}

// The words for a section only one side has. With the order known they say what the skill did since the older document;
// without it they say only which side has the section.
function oneSided(side: "left" | "right", order: RunOrder): string {
  if (order === "unknown") return `Only in the ${side} document.`;
  const olderSide = order === "right-newer" ? "left" : "right";
  const onlyInNewer = side !== olderSide;
  return `${onlyInNewer ? "Added to" : "Removed from"} the skill since the ${olderSide} document.`;
}

// The section's definition in the skill changed between the two documents: the unit records the hash it was written under.
const definitionChanged = (left: SampleUnit, right: SampleUnit): boolean => Boolean(left.hash) && Boolean(right.hash) && left.hash !== right.hash;
const sameContent = (left: SampleUnit, right: SampleUnit): boolean => left.status === right.status && left.contentMd.trim() === right.contentMd.trim();

// Why a section differs, when it does: its text in the skill changed (the unit's generation hash), it was regenerated,
// or a skill-wide change touched every section. Reasons are what the two documents' records say, never a guess at the
// model: a section with the same hash on both sides and no recorded change says so. A changed answer is not named here:
// the documents do not record which sections an answer decides, so it is reported once for the run (runReasons).
export function sectionReasons(
  left: SampleUnit | undefined,
  right: SampleUnit | undefined,
  context: { skillWide: string[]; regenerated: readonly string[]; order?: RunOrder },
): string[] {
  if (!left) return [oneSided("right", context.order ?? "unknown")];
  if (!right) return [oneSided("left", context.order ?? "unknown")];
  const reasons: string[] = [];
  if (definitionChanged(left, right)) reasons.push(sameContent(left, right) ? "The section's definition changed; the text is the same." : "The section was edited.");
  if (context.regenerated.includes(right.sectionId)) reasons.push("The section was regenerated.");
  reasons.push(...context.skillWide);
  return reasons.length ? reasons : ["No change to the skill is recorded for this section."];
}

// What changed for the whole run, said once: the answers that differ (the document records the answers, not the
// sections each decides) and the skill-wide changes.
export function runReasons(left: SkillIteration, right: SkillIteration): string[] {
  const answers = changedAnswerKeys({ ...(left.answers ?? {}), ...(left.structuring_answers ?? {}) }, { ...(right.answers ?? {}), ...(right.structuring_answers ?? {}) });
  return [...(answers.length ? [`An answer changed: ${answers.join(", ")}.`] : []), ...skillWideReasons(left, right)];
}

function stateOf(left: SampleUnit | undefined, right: SampleUnit | undefined, diff: DiffPart[], citations: CitationChange): SectionState {
  if (!left) return "added";
  if (!right) return "removed";
  const changed = !sameStatus(left, right) || diffChanged(diff) || citations.added.length > 0 || citations.removed.length > 0 || definitionChanged(left, right);
  return changed ? "changed" : "unchanged";
}

// The two documents' sections aligned by section id, one row per section.
export function alignSections(left: SkillIteration, right: SkillIteration): SectionRow[] {
  const a = unitsOf(left);
  const b = unitsOf(right);
  const byLeft = new Map(a.map((unit) => [unit.sectionId, unit]));
  const byRight = new Map(b.map((unit) => [unit.sectionId, unit]));
  const wide = skillWideReasons(left, right);
  const order = runOrder(left, right);
  const regenerated = right.regenerated_sections ?? [];
  return alignedIds(a, b).map((sectionId) => {
    const l = byLeft.get(sectionId);
    const r = byRight.get(sectionId);
    const diff = paragraphDiff(l?.contentMd ?? "", r?.contentMd ?? "");
    const citations = citationChange(l, r);
    const state = stateOf(l, r, diff, citations);
    return {
      sectionId,
      heading: unitHeading((r ?? l)!),
      left: l,
      right: r,
      state,
      statusChange: l && r && !sameStatus(l, r) ? { from: l.status, to: r.status } : null,
      diff,
      citations,
      sourcesLeft: sourcesUsed(l),
      sourcesRight: sourcesUsed(r),
      reasons: state === "unchanged" ? [] : sectionReasons(l, r, { skillWide: wide, regenerated, order }),
    };
  });
}

// --- against the output example -----------------------------------------------------------------------------------

// A section of the skill's output example, as GET /api/skills/{id}/example reads it.
export interface ExampleSection {
  heading: string;
  text: string;
}

export interface ExampleRow {
  heading: string;
  // "matched": the document has a section under that heading; "missing": the example has it and the document does not;
  // "extra": the document has it and the example does not.
  match: "matched" | "missing" | "extra";
  unit?: SampleUnit;
  example?: ExampleSection;
  // The example's paragraphs against the document's, for a matched section.
  diff: DiffPart[];
}

// A test document against the skill's output example by section: headings are matched on the same key the Word export
// matches a template's headings (lib/sampleRun.ts headingKey). A heading both have twice pairs in order. Rows follow the
// example's order, with a section only the document has after the section that precedes it in the document.
export function alignWithExample(units: readonly SampleUnit[], example: readonly ExampleSection[]): ExampleRow[] {
  const used = new Set<number>();
  const rows: ExampleRow[] = example.map((section) => {
    const key = headingKey(section.heading);
    const at = key ? units.findIndex((unit, index) => !used.has(index) && (headingKey(unitHeading(unit)) === key || headingKey(unit.sectionId) === key)) : -1;
    if (at < 0) return { heading: section.heading, match: "missing", example: section, diff: [] };
    used.add(at);
    return { heading: section.heading, match: "matched", unit: units[at], example: section, diff: paragraphDiff(section.text, units[at].contentMd) };
  });
  units.forEach((unit, index) => {
    if (used.has(index)) return;
    const extra: ExampleRow = { heading: unitHeading(unit), match: "extra", unit, diff: [] };
    // Placed after the row of the unit just before it in the document (matched, or an extra placed a moment ago), so a run
    // of extras keeps the document's order.
    const after = index > 0 ? rows.findIndex((row) => row.unit === units[index - 1]) : -1;
    rows.splice(after + 1, 0, extra);
  });
  return rows;
}
