// The Builder conversation as a file the team can share (GET /api/skill-sessions/{sessionId}/transcript): every
// message in order, each reply's prompt version and structured turn with what became of its proposals, the test runs
// from the chat, the colleague's intake decisions, and a header naming the skill. JSON is the object itself; Markdown
// and Word are written here by hand, every piece of text a person or the model wrote kept as text, never as markup.
//
// What it never holds: another user's content (a tester's files, comments or documents), a test document's text, a
// stored file's content, id or location, or a prompt. The text of each message is the owner's own conversation and is
// kept as written.
import { answerableReplies } from "../../lib/cardAnswers";
import { mayReadConversation } from "../../lib/conversationAccess";
import { INTAKE_DEFS } from "../../lib/intake";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { kindLabel } from "../../lib/skillOptimize";
import { normalizeEmail } from "../../shared/email";
import {
  TRANSCRIPT_VERSION,
  type SkillSessionTranscript,
  type TranscriptConfirmation,
  type TranscriptEntry,
  type TranscriptFormat,
  type TranscriptOutcome,
  type TranscriptSuggestion,
} from "../../shared/api/sessions";
import type { SkillMessage, SkillRecord } from "../../shared/api/skills";
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { buildSummaryOf } from "../skills/access";
import { samePrincipal } from "../skills/lifecycle";
import { viewerOf } from "../skills/service";
import { creatorFiles } from "../skills/workspace";
import type { User } from "../users/store";
import { requireCreator } from "./api";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const CONTENT_TYPES: Record<TranscriptFormat, string> = { md: "text/markdown; charset=utf-8", json: "application/json; charset=utf-8", docx: DOCX };

const labelOf = (item: string): string => INTAKE_DEFS.find((def) => def.id === item)?.label ?? item;

// --- building the transcript ------------------------------------------------------------------------------------

// An entry still marked open on a reply no card may answer now was never answered: the conversation moved on past it.
const statusOn = (status: string, latest: boolean): string => (status === "open" && !latest ? "unanswered" : status);

function suggestionsOf(message: SkillMessage, latest: boolean): TranscriptSuggestion[] {
  return (message.suggestions ?? []).map((item) => ({
    id: item.id,
    target: item.target,
    proposal: item.proposal,
    reason: item.reason,
    evidence: item.evidence_ref,
    action: item.action,
    status: statusOn(item.status, latest),
    // A build's summary, as the API gives it (skills/access.ts), never the stored build.
    ...(item.build ? { build_summary: buildSummaryOf(item.build) } : item.build_summary ? { build_summary: item.build_summary } : {}),
  }));
}

function confirmationsOf(message: SkillMessage, latest: boolean): TranscriptConfirmation[] {
  return (message.pending_confirmations ?? []).map((item) => ({
    id: item.id,
    field: item.field,
    section: item.section,
    from: item.from,
    to: item.to,
    reason: item.reason,
    status: statusOn(item.status, latest),
  }));
}

function runOf(message: SkillMessage): TranscriptEntry["run"] {
  if (message.kind !== "run" || !message.run) return null;
  const decisions = message.run.open_decisions.map((item) => ({ section_id: String(item.section_id), heading: String(item.heading), reason: String(item.reason) }));
  return { iteration_id: message.run.iteration_id, counts: { ...message.run.counts }, open_decisions: decisions };
}

function roleOf(message: SkillMessage): TranscriptEntry["role"] {
  if (message.role !== "assistant") return "colleague";
  return message.kind === "run" ? "run" : "builder";
}

function entryOf(message: SkillMessage, index: number, latest: boolean): TranscriptEntry {
  return {
    index,
    at: message.created_at,
    role: roleOf(message),
    text: message.text,
    prompt_version: message.prompt_version ?? null,
    asks: (message.asks ?? []).map((item) => ({ item, label: labelOf(item) })),
    confirms: [...(message.confirms ?? [])],
    suggestions: suggestionsOf(message, latest),
    confirmations: confirmationsOf(message, latest),
    input_declarations: (message.input_declarations ?? []).map((item) => ({ section: item.section, input_key: item.input_key, question: item.question })),
    structuring_questions: [...(message.structuring_questions ?? [])],
    run: runOf(message),
  };
}

const confirmationWhat = (item: TranscriptConfirmation): string =>
  `${item.field}${item.section ? ` (${item.section})` : ""}: ${item.from ? `"${item.from}" to ` : ""}"${item.to}"`;

function outcomesOf(entries: readonly TranscriptEntry[]): SkillSessionTranscript["outcomes"] {
  const outcomes: SkillSessionTranscript["outcomes"] = { accepted: [], declined: [] };
  const add = (status: string, outcome: TranscriptOutcome) => {
    if (status === "accepted") outcomes.accepted.push(outcome);
    if (status === "declined") outcomes.declined.push(outcome);
  };
  for (const entry of entries) {
    for (const item of entry.suggestions) add(item.status, { reply: entry.index, id: item.id, kind: "suggestion", what: item.proposal });
    for (const item of entry.confirmations) add(item.status, { reply: entry.index, id: item.id, kind: "confirmation", what: confirmationWhat(item) });
  }
  return outcomes;
}

// The colleague's own decisions in the ledger: an entry recorded by anyone else is left out.
function decisionsOf(skill: SkillRecord): SkillSessionTranscript["intake_decisions"] {
  return (skill.intake_ledger ?? [])
    .filter((entry) => !entry.by || samePrincipal(skill.owner, entry.by))
    .map((entry) => ({ item: entry.item, label: labelOf(entry.item), decision: entry.decision, at: entry.at }));
}

export function buildTranscript(skill: SkillRecord, messages: readonly SkillMessage[], context: { sessionId: string; exportedAt: Date }): SkillSessionTranscript {
  const answerable = new Set(answerableReplies(messages));
  const entries = messages.map((message, at) => entryOf(message, at + 1, answerable.has(message)));
  return {
    format: TRANSCRIPT_VERSION,
    exported_at: context.exportedAt.toISOString(),
    session_id: context.sessionId,
    skill: { id: skill.id, name: skill.name, document_type: skill.document_type, version: skill.version, status: skill.status, owner: skill.owner },
    files: creatorFiles(skill).map((file) => ({ name: file.name, role: kindLabel(file.kind) })),
    intake_decisions: decisionsOf(skill),
    entries,
    outcomes: outcomesOf(entries),
  };
}

// --- the written forms --------------------------------------------------------------------------------------------

const STATUS_WORDS: Record<string, string> = {
  open: "open",
  accepted: "accepted",
  declined: "declined",
  lapsed: "passed over",
  pending: "asked next",
  carried: "asked again on the next reply",
  unanswered: "not answered",
};
const statusWord = (status: string): string => STATUS_WORDS[status] ?? status;
const ROLE_WORDS: Record<TranscriptEntry["role"], string> = { colleague: "Colleague", builder: "Skill Builder", run: "Test run" };

// Every line break a message may hold: CRLF, a lone CR and a lone LF, each of which a Markdown reader ends a line on.
const LINE_BREAK = /\r\n|\r|\n/;
const lines = (body: string): string[] => body.split(LINE_BREAK);

// How a piece of text a person or the model wrote is written in one form: Markdown escapes it, Word keeps it as is.
type Write = (value: string) => string;

// A structured field on one line: a line break of theirs never starts a heading, a list or a quote.
const oneLine = (value: string): string => value.replace(/[\r\n]+/g, " ").trim();
// Written so that no markup of theirs survives in a viewer that does not sanitise: "\" first (so one of theirs cannot
// cancel an escape written here), "&", "<" and ">" as entities (no tag or comment survives), "[" (with a "!" before
// it), "*", "~", a backtick and an "_" outside a word (snake_case stays readable and is not emphasis) escaped. A bare
// link is broken so a viewer does not make one: "scheme://" and "mailto:" at the colon, "www." at the dot, and the "@" of
// an email address, each as an entity that shows as the character. The link step runs last: its entities are not
// escaped again, and no case is changed.
const BARE_LINK = /[a-z][a-z0-9+.-]*:(?=\/\/)|mailto:|www\./gi;
const EMAIL_AT = /(?<=[\w.+-])@(?=[a-z0-9_-]+\.[a-z0-9])/gi;
const breakLink = (match: string): string => `${match.slice(0, -1)}${match.endsWith(":") ? "&#58;" : "&#46;"}`;
const escapeMarkup = (value: string): string =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/!(?=\[)/g, "\\!")
    .replace(/[[*~`]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&")
    .replace(BARE_LINK, breakLink)
    .replace(EMAIL_AT, "&#64;");
const text: Write = (value) => escapeMarkup(oneLine(value));
// Word takes any character but a control one, which an XML part cannot hold.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
const plain: Write = (value) => oneLine(value).replace(CONTROL, "");

// A value inside a table cell: one line, no column breaks.
const cell = (value: string): string => text(value || "-").replace(/\|/g, "\\|");

// A line of a message that would open a block of its own (a heading, a quote, a list, a fence, a table row, a setext
// underline or a numbered item) has that marker escaped, so it stays a line of text inside the quote. A ">" is already
// an entity by then, which opens nothing.
function plainLine(line: string): string {
  return escapeMarkup(line)
    .replace(/^(\s*)([#+*=_~`|-])/, "$1\\$2")
    .replace(/^(\s*\d+)([.)])/, "$1\\$2");
}

// The message as written, quoted line by line so nothing in it is read as the log's own structure.
const quoted = (body: string): string =>
  body.trim() ? lines(body.trim()).map((line) => (line.trim() ? `> ${plainLine(line)}` : ">")).join("\n") : "> (no text)";

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// A build's summary in words: its sections, rules, guardrails and questions, and what worked it out.
function buildLine(item: TranscriptSuggestion, write: Write): string {
  const summary = item.build_summary;
  if (!summary) return "";
  const headings = summary.headings.length ? ` (${write(summary.headings.join(", "))})` : "";
  return ` Build: ${count(summary.sections, "section", "sections")}${headings}; ${count(summary.rules, "rule", "rules")}, ${count(summary.guardrails, "guardrail", "guardrails")}, ${count(summary.author_questions, "question", "questions")} for the author; model ${write(summary.model)}, prompt ${write(summary.prompt_version)}.`;
}

function suggestionLines(entry: TranscriptEntry, write: Write): string[] {
  if (!entry.suggestions.length) return [];
  return [
    "",
    "**Suggestions**",
    "",
    ...entry.suggestions.map((item) => {
      const reason = item.reason ? ` Reason: ${write(item.reason)}` : "";
      const evidence = item.evidence ? ` Evidence: ${write(item.evidence)}` : "";
      return `- [${statusWord(item.status)}] ${write(item.proposal)}${reason}${evidence}${buildLine(item, write)}`;
    }),
  ];
}

function confirmationLines(entry: TranscriptEntry, write: Write): string[] {
  if (!entry.confirmations.length) return [];
  return [
    "",
    "**Changes held for a yes**",
    "",
    ...entry.confirmations.map((item) => `- [${statusWord(item.status)}] ${write(confirmationWhat(item))}${item.reason ? `. Reason: ${write(item.reason)}` : ""}`),
  ];
}

function authorPromptLines(entry: TranscriptEntry, write: Write): string[] {
  const prompts = [
    ...entry.input_declarations.map((item) => `- ${item.section ? `${write(item.section)}: ` : ""}${write(item.question)}${item.input_key ? ` (input ${write(item.input_key)})` : ""}`),
    ...entry.structuring_questions.map((question) => `- Before drafting: ${write(question)}`),
  ];
  return prompts.length ? ["", "**The skill will ask the author**", "", ...prompts] : [];
}

function runLines(run: TranscriptEntry["run"], write: Write): string[] {
  if (!run) return [];
  const counts = Object.entries(run.counts).filter(([, count]) => count > 0).map(([status, count]) => `${write(status)} ${count}`);
  const decisions = run.open_decisions.map((item) => `- ${write(item.heading)} (${write(item.reason)})`);
  return [
    "",
    `Document ${write(run.iteration_id)}. Sections: ${counts.join(", ") || "none"}.`,
    ...(decisions.length ? ["", "**Decisions left for the author**", "", ...decisions] : []),
  ];
}

// What the reply asked and proposed after its text, with each outcome.
function structuredLines(entry: TranscriptEntry, write: Write): string[] {
  const asks = entry.asks.length ? ["", `**Asks about:** ${entry.asks.map((item) => write(item.label)).join(", ")}`] : [];
  return [...asks, ...suggestionLines(entry, write), ...confirmationLines(entry, write), ...authorPromptLines(entry, write), ...runLines(entry.run, write)];
}

function entryHeading(entry: TranscriptEntry, write: Write): string {
  const version = entry.prompt_version ? ` · prompt ${write(entry.prompt_version)}` : "";
  return `${entry.index}. ${ROLE_WORDS[entry.role]} · ${write(entry.at) || "time not recorded"}${version}`;
}

// One message's body: its text, then what the reply asked and proposed, with each outcome.
export function entryMarkdown(entry: TranscriptEntry): string {
  return [quoted(entry.text), ...structuredLines(entry, text)].join("\n");
}

const headerFields = (transcript: SkillSessionTranscript): [string, string][] => [
  ["Skill id", transcript.skill.id],
  ["Name", transcript.skill.name],
  ["Document type", transcript.skill.document_type],
  ["Version", transcript.skill.version],
  ["Status", transcript.skill.status],
  ["Owner", transcript.skill.owner],
  ["Session", transcript.session_id],
  ["Exported", transcript.exported_at],
];

const fileLines = (transcript: SkillSessionTranscript, write: Write): string[] =>
  transcript.files.length ? transcript.files.map((file) => `- ${write(file.name)} (${write(file.role)})`) : ["No files attached."];

const decisionLines = (transcript: SkillSessionTranscript, write: Write): string[] =>
  transcript.intake_decisions.length
    ? transcript.intake_decisions.map((item) => `- ${write(item.label)}: ${write(item.decision.replace(/_/g, " "))} (${write(item.at)})`)
    : ["No decisions recorded."];

// The accepted and declined proposals: under third-level headings in the Markdown, under bold labels in Word (where
// the part is already a section of its own).
function outcomeLines(transcript: SkillSessionTranscript, write: Write, label: (heading: string) => string): string[] {
  const line = (item: TranscriptOutcome) => `- Message ${item.reply}: ${write(item.what)}`;
  const { accepted, declined } = transcript.outcomes;
  return [label("Accepted"), "", ...(accepted.length ? accepted.map(line) : ["None."]), "", label("Declined"), "", ...(declined.length ? declined.map(line) : ["None."])];
}

export function transcriptMarkdown(transcript: SkillSessionTranscript): string {
  const entries = transcript.entries.flatMap((entry) => ["", `### ${entryHeading(entry, text)}`, "", entryMarkdown(entry)]);
  return [
    `# Conversation log: ${text(transcript.skill.name) || "Untitled skill"}`,
    "",
    "| Field | Value |",
    "| --- | --- |",
    ...headerFields(transcript).map(([field, value]) => `| ${field} | ${cell(value)} |`),
    "",
    "## Files",
    "",
    ...fileLines(transcript, text),
    "",
    "## Intake decisions",
    "",
    ...decisionLines(transcript, text),
    "",
    "## Conversation",
    ...(entries.length ? entries : ["", "No messages yet."]),
    "",
    "## Proposals accepted and declined",
    "",
    ...outcomeLines(transcript, text, (heading) => `### ${heading}`),
    "",
  ].join("\n");
}

// --- Word ---------------------------------------------------------------------------------------------------------

// Word paragraphs from the log's own lines: a bold label ("**Suggestions**") in bold, a list line as a bullet, any
// other line as written. Only the log's own lines are read this way: what a person or the model wrote is in them
// as plain text (`plain`), and a message's text never is (messageParagraphs).
function lineParagraphs(source: readonly string[]): Paragraph[] {
  return source
    .filter((line) => line.trim())
    .map((line) => {
      const bold = /^\*\*(.+?)\*\*(.*)$/.exec(line);
      if (bold) return new Paragraph({ children: [new TextRun({ text: bold[1], bold: true }), new TextRun(bold[2])], spacing: { before: 120, after: 60 } });
      if (line.startsWith("- ")) return new Paragraph({ children: [new TextRun(line.slice(2))], bullet: { level: 0 }, spacing: { after: 40 } });
      return new Paragraph({ children: [new TextRun(line)], spacing: { after: 80 } });
    });
}

// A message's text as literal runs, one paragraph per line: no markup of theirs is read, whatever it looks like.
function messageParagraphs(body: string): Paragraph[] {
  const source = body.trim() ? lines(body.trim()) : ["(no text)"];
  return source.map((line) => new Paragraph({ children: [new TextRun({ text: line.replace(CONTROL, ""), italics: true })], indent: { left: 360 }, spacing: { after: 60 } }));
}

const heading = (value: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel]) => new Paragraph({ heading: level, children: [new TextRun(plain(value))], spacing: { before: 240, after: 120 } });

// The log as a Word file, written here with the same Word library as the document writer (lib/render/documentDocx.ts)
// but with every person's and the model's text as literal runs.
export async function transcriptDocx(transcript: SkillSessionTranscript): Promise<Buffer> {
  const { skill } = transcript;
  const children: Paragraph[] = [
    heading(`Conversation log: ${plain(skill.name) || "Untitled skill"}`, HeadingLevel.HEADING_1),
    ...headerFields(transcript).map(([field, value]) => new Paragraph({ children: [new TextRun({ text: `${field}: `, bold: true }), new TextRun(plain(value) || "-")], spacing: { after: 40 } })),
    heading("Files", HeadingLevel.HEADING_2),
    ...lineParagraphs(fileLines(transcript, plain)),
    heading("Intake decisions", HeadingLevel.HEADING_2),
    ...lineParagraphs(decisionLines(transcript, plain)),
    heading("Conversation", HeadingLevel.HEADING_2),
    ...transcript.entries.flatMap((entry) => [heading(entryHeading(entry, plain), HeadingLevel.HEADING_3), ...messageParagraphs(entry.text), ...lineParagraphs(structuredLines(entry, plain))]),
    heading("Proposals accepted and declined", HeadingLevel.HEADING_2),
    ...lineParagraphs(outcomeLines(transcript, plain, (label) => `**${label}**`)),
  ];
  const document = new Document({
    styles: { default: { document: { run: { font: "Arial", size: 22 } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 } } }, children }],
  });
  return Packer.toBuffer(document);
}

// --- the route's work -----------------------------------------------------------------------------------------------

// A file name with nothing a header or a file system could misread: letters, digits, dot, dash and underscore.
export function transcriptFileName(skill: Pick<SkillRecord, "id" | "name">, format: TranscriptFormat): string {
  const base = (skill.name || skill.id).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, "").slice(0, 80) || "skill";
  return `${base}_conversation.${format}`;
}

// The session's owner, or a Business Administrator reviewing the skill while it is in Admin Review (access.ts gives
// the reviewer the skill's messages on that view; lib/conversationAccess.ts is the rule the studio's menu reads too).
// Anyone else, a tester among them, is refused as the other session routes refuse them.
async function readableSession(deps: Deps, user: User, sessionId: string): Promise<{ skill: SkillRecord; sessionId: string }> {
  const session = await deps.sessions.get(sessionId);
  if (!session) throw new HttpError(404, "session_not_found", "Session not found.");
  const skill = await deps.skills.get(session.skillId);
  if (!skill) throw new HttpError(404, "session_not_found", "Session not found.");
  if (session.ownerEmail === normalizeEmail(user.email)) {
    requireCreator(user);
    return { skill, sessionId: session.id };
  }
  if (mayReadConversation(skill, viewerOf(user))) return { skill, sessionId: session.id };
  throw new HttpError(403, "session_forbidden", "You cannot access another user's session.");
}

export interface TranscriptFile {
  data: Uint8Array;
  contentType: string;
  fileName: string;
  skillId: string;
  messages: number;
}

export async function sessionTranscript(deps: Deps, user: User, sessionId: string, format: TranscriptFormat): Promise<TranscriptFile> {
  const { skill, sessionId: id } = await readableSession(deps, user, sessionId);
  const messages = await deps.skills.messages(skill.id);
  const transcript = buildTranscript(skill, messages, { sessionId: id, exportedAt: deps.now() });
  const data = await encode(transcript, format);
  return { data, contentType: CONTENT_TYPES[format], fileName: transcriptFileName(skill, format), skillId: skill.id, messages: messages.length };
}

async function encode(transcript: SkillSessionTranscript, format: TranscriptFormat): Promise<Uint8Array> {
  if (format === "docx") return new Uint8Array(await transcriptDocx(transcript));
  const body = format === "json" ? `${JSON.stringify(transcript, null, 2)}\n` : transcriptMarkdown(transcript);
  return new TextEncoder().encode(body);
}
