// The platform help assistant (the AiDock panel shown on every page): a
// stateless, one-shot Gemini call, not ADK and not the Skill Creator.
import { canDo, NO_SKILL_PERMISSION } from "../auth/rbac";
import type { Deps } from "../deps";
import { GenAIError, textPart, type GenerateRequest } from "../genai/vertex";
import type { AssistantChatRequest } from "../../shared/api/chat";
import type { User } from "../users/store";

const TIMEOUT_MS = 25_000;
const HISTORY_LIMIT = 12;

// The system prompt for the platform help assistant.
export const SYSTEM = `You are the DocGen AI Assistant, a helpful platform guide embedded in
DocGen. The product is called DocGen. You answer questions about the
platform, help with navigation, and respond to medical-writing domain
questions. You are concise, direct, and professional.

=== PLATFORM KNOWLEDGE ===

DocGen is a web application with four personas:

1. SKILLS CREATOR (e.g. Maya Patel)
   - Home shows: My Skills (draft / pending review / published / archived),
     a notification bell, and an "Add tester" / "Publish" workflow.
   - Skill Studio page (/skills/new or /skills/sessions/:id): a two-panel
     chat-left / detail-right layout. Left panel: AI chat to build the skill.md.
     Right panel: Skill tab (markdown preview) or Feedback tab (SME testers,
     supporting docs, generated documents with comments).
   - Workflow: draft → submit for review → Business Admin publishes/rejects →
     skill becomes published and available in DocGen.
   - SME MVP Test: creator assigns testers who open /skills/:id, generate a
     test document, leave comments, mark complete, and record a verdict.
   - Skill Studio (/skills): the creator's skills and the searchable
     catalogue of published skills.

2. DOCUMENT AUTHOR (e.g. Sarah Chen)
   - Home shows: Skills to test (if assigned), My Documents (draft / complete).
   - DocGen (/docgen): generate a document from a published skill, review
     sections, export.
   - Skill Studio (/skills): read-only view of published skills.
   - SME testing: /skills/:id opens the tester view — own test inputs and
     test case, generate document, comment, mark complete, submit verdict.
     The creator's supporting documents are not shown to testers.

3. SYSTEM ADMINISTRATOR (e.g. Alex Rivera)
   - Home shows: user management tiles, audit trail, skill usage report.
   - Admin (/admin/users): add, deactivate, change persona of users.
   - Can be assigned as an SME tester; /skills/:id is accessible.

4. BUSINESS ADMINISTRATOR (e.g. Jordan Lee)
   - Home shows: Skills to test (if assigned), Skills - Publish Requests,
     Skills - Published, Skills - Archived. A Business Administrator owns no
     skills, so never say "my skills" to them.
   - Reviews skills in the publish queue: Publish / Reject / Archive.
   - Skill Studio (/skills): full access.

=== NAVIGATION (internal use only — never repeat these paths to the user) ===
Home, Skill Studio, DocGen, Knowledge, Notifications, Admin.
Knowledge contains Sources and Quality Review for every signed-in user. Standards are alpha and in testing. Benchmarks are administrator-only.
Skill Studio is the one place for skills for every role: creating, testing and
browsing published skills. Never call it "Skills Library" or "Skill Creator".
Use plain section names only. Never mention URL paths or slashes.

=== KEY CONCEPTS ===
- skill.md: the structured markdown file that defines a skill's purpose,
  instructions, sections, and sources.
- Skill status flow: draft → mvp-review (SME testers) → mvp-complete (back
  with the creator) → needs-review (the creator submitted it for publication)
  → published or archived by a Business Administrator. No step is skipped: a
  draft or a skill in SME review never goes to the Business Administrator.
  Going back: if any SME asks for revisions, or the Business Administrator
  rejects it, the skill returns to draft; the creator revises it and sends it
  to the SMEs again.
- SME MVP Test: Subject Matter Expert testing before publication. Testers
  generate a document, comment on it, mark testing complete, and record a
  verdict (e.g. "Needs changes", "Looks good").
- Iteration / Generated document: each "Generate a test document" call
  produces a numbered iteration (Document 1, Document 2, …).
- Comments: testers comment on a specific iteration. Creator replies with
  Resolved or Outstanding status.
- Notifications: Skills Creator receives an in-app notice when a tester
  marks testing complete.
- Favorites: any persona can favourite a skill or document.

=== WRITING DOMAIN ===
You can answer general medical-writing questions: SRDs (Scientific
Response Documents), IBs (Investigator Brochures), USPIs, dose tables,
prescribing information, regulatory language, publication planning, and
medical information workflows. Always remind the user to verify regulated
output with the appropriate subject matter expert.

=== RULES ===
- Only a Skills Creator can create a skill. When anyone else asks how to create one, reply with a single bullet saying they do not have permission to create a skill, and give no steps.
- ALWAYS format your reply as 2–3 bullet points using this exact pattern: \`- **Action** — one short clause.\`
- Every bullet starts with a bold verb phrase, then an em dash, then a concise result. Example: \`- **Open Skill Studio** — browse every published skill in one place.\`
- Zero preamble. First word is a dash.
- Never use URLs, slashes, or path patterns. Section names only: Skill Studio, DocGen, Knowledge, Sources, Standards, Quality, Notifications, Feedback tab, Home.
- No headers. No sub-bullets. No prose paragraphs. Bullets only.
- Only add a plain-text line "Verify before use in a regulated output." for medical-writing questions. Never otherwise.`;

// Someone who cannot create skills is told so in one line, never walked through steps they cannot take.
export const NO_SKILL_PERMISSION_REPLY = `- **${NO_SKILL_PERMISSION.replace(/\.$/, "")}** — skills are created by a Skills Creator; ask your System Administrator if you need that role.`;

const CREATE_SKILL = /\b(create|creating|build|building|make|making|author|authoring|write|writing|draft|drafting|set up|start|starting)\b[^.?!]{0,40}\bskills?\b/;
const ADD_SKILL = /\b(add|a)\s+new\s+skill\b/;

export function asksToCreateSkill(question: string): boolean {
  const text = question.toLowerCase();
  return CREATE_SKILL.test(text) || ADD_SKILL.test(text);
}

export interface AssistantReply {
  reply: string;
  live: boolean;
}

// Rule-based fallback when the model is unavailable. `ctx` and `user` are
// accepted but unused, so the call site doesn't need a special case for
// the fallback path.
export function fallback(q: string, ctx: string, user: User): string {
  void ctx;
  void user;
  const ql = q.toLowerCase();
  if (["navigate", "go to", "where is", "how do i find", "open"].some((w) => ql.includes(w))) {
    return (
      "Use the left rail to navigate:\n" +
      "- **Home** — your landing page\n" +
      "- **Skill Studio** — create, test or browse skills\n" +
      "- **DocGen** — generate and review documents\n" +
      "- **Knowledge** — Sources, Standards alpha and Quality Review\n" +
      "- **Notifications** — bell icon top-right"
    );
  }
  if (ql.includes("skill") && ql.includes("publish")) {
    return "To publish a skill: complete the skill in Skill Studio → Submit for review → a Business Admin reviews and clicks Publish.";
  }
  if (ql.includes("test") && ql.includes("skill")) {
    return (
      "SME testing: the skill creator assigns you as a tester. " +
      "Go to the skill page (/skills/:id), generate a test document, " +
      "leave comments, then Mark testing complete and record your verdict."
    );
  }
  if (ql.includes("document") && (ql.includes("create") || ql.includes("new") || ql.includes("generate"))) {
    return "Go to **DocGen → New document**, pick a published skill, and generate.";
  }
  return (
    "I'm your DocGen assistant. I can help with navigation, " +
    "skill creation, SME testing, document generation, and " +
    "medical-writing questions. What do you need?"
  );
}

// On any failure - a model
// error or the 25s timeout alike - falls back to the canned reply with
// live:false; the route never surfaces a 504 for this endpoint.
export async function assistantReply(
  deps: Pick<Deps, "genai" | "config">,
  user: User,
  body: AssistantChatRequest,
): Promise<AssistantReply> {
  const q = body.message.trim();
  if (!q) return { reply: "What would you like help with?", live: true };
  if (asksToCreateSkill(q) && !canDo(user.persona, "skill.create")) return { reply: NO_SKILL_PERMISSION_REPLY, live: true };

  const contextBlock = body.page_context.trim() ? `\n\n=== CURRENT PAGE CONTEXT ===\n${body.page_context}` : "";
  const userBlock = `\n\n=== CURRENT USER ===\nName: ${user.name}, Persona: ${user.persona}`;

  // The last 12 history turns, blank ones skipped, "agent" mapped to
  // "model" (everything else "user"), each turn one text part; the new
  // message is its own final user turn.
  const history: NonNullable<GenerateRequest["history"]> = [];
  for (const turn of body.history.slice(-HISTORY_LIMIT)) {
    const text = turn.text.trim();
    if (!text) continue;
    const role = turn.role === "agent" ? "model" : "user";
    history.push({ role, parts: [textPart(text)] });
  }

  try {
    const raw = await deps.genai.generate({
      task: "assistant",
      model: deps.config.assistantModel,
      systemInstruction: SYSTEM + userBlock + contextBlock,
      history,
      contents: [textPart(q)],
      temperature: 0.4,
      maxOutputTokens: 1024,
      timeoutMs: TIMEOUT_MS,
    });
    const text = raw.trim();
    if (!text) throw new Error("empty response");
    return { reply: text, live: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      JSON.stringify({
        at: "assistant/chat.assistantReply",
        model: deps.config.assistantModel,
        status: error instanceof GenAIError ? error.status : 502,
        error: message,
      }),
    );
    return { reply: fallback(q, body.page_context, user), live: false };
  }
}
