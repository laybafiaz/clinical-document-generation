// The behavioural conformance harness for the Skill Builder (agent-conduct design 7). A scenario is a list of steps
// played against the real session service with the in-memory stores and a scripted model, so it never touches the
// network. It reads only public surfaces: the stored messages, the skill record, the intake state, the readiness
// report and the reason-code log lines, so it survives a change to how a turn is built inside the service.
//
//   user(text, files?)   the colleague writes (and attaches files), through postSessionMessage, the route's function
//   userAnswering(accept, text?)  the colleague answers by card: the ids to accept (or a function of the context, for ids
//                       read from the stored replies), with no text by default; the refusal, when there is one, is in
//                       ctx.lastError
//   model(turn)         what the scripted model returns for the call the step before it caused: the model steps
//                       that follow a user step are that turn's replies (the first call, then any repair). With no
//                       user step before it, the reply is queued for the next one.
//   run(output?, body?)  the owner runs a test document, through runIteration, with the document supplied
//   runInChat(body, write?)  the owner runs the skill from the chat, through runInSession (the session run route's
//                       function), with a fake document agents client: `write` gives each requested section's unit.
//                       `body` may be a function of the context, for a run that names an earlier document.
//   expectThat(fn)       an assertion over the context as it stands after the steps before it
import { vi } from "vitest";
import type { AgentsClient } from "@/server/agents/client";
import { CONTRACT, type Envelope, type GenerationRequest } from "@/server/agents/contract";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, type Deps } from "@/server/deps";
import { DEFAULT_DOCUMENT_MODEL } from "@/server/genai/models";
import { MemoryGenAI, type GenerateRequest } from "@/server/genai/vertex";
import { exportTestDocument } from "@/server/render/templateExport";
import { postSessionMessage, startSkillSession } from "@/server/skill-sessions/api";
import { runInSession, sessionRunSetup } from "@/server/skill-sessions/run";
import { unzipBounded } from "@/server/skill-sessions/sources";
import { intakeOf } from "@/server/skills/intake";
import { readinessOf } from "@/server/skills/readiness";
import { runIteration, uploadSkillFile } from "@/server/skills/service";
import type { User } from "@/server/users/store";
import { askedCountsFrom, type AskedCounts } from "@/lib/intake";
import { SkillChatRequest } from "@/shared/api/chat";
import { SkillSessionRunRequest, type SkillSessionRunResponse, type SkillSessionRunSetup } from "@/shared/api/sessions";
import { SkillIterationRequest, type IntakeState, type SkillMessage, type SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";

export const COLLEAGUE: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
const CHAT_MODEL = "gemini-2.5-flash";
const NOW = new Date("2026-10-11T09:00:00.000Z");
// The reply a user step gets when the scenario scripted none for it: a bare acknowledgement that changes nothing.
const QUIET_TURN = { assistant_message: "Noted." };

export interface ScenarioFile {
  name: string;
  data: Uint8Array | string;
  // The role the colleague gives the upload: reference (the default), template, training (an output example).
  kind?: string;
}

// A reason-code line the service logged: `{ at: "skill-sessions/...", skillId, model, reasons | reason, ... }`.
export interface LogLine {
  at: string;
  skillId?: string;
  reasons?: string[];
  reason?: string;
  [key: string]: unknown;
}

export interface ExportedDocument {
  xml: string;
  parts: Record<string, Uint8Array>;
  report: Record<string, unknown>;
}

export interface Ctx {
  skill: SkillRecord;
  messages: SkillMessage[];
  intake: IntakeState;
  readiness: ReturnType<typeof readinessOf>;
  // The `skill-sessions/` log lines captured from console.warn and console.error so far.
  logs: LogLine[];
  // Every reason code in those lines, in order.
  reasons: string[];
  // How often the Builder asked each intake item so far, read from the stored assistant messages.
  asked: AskedCounts;
  assistantTexts: string[];
  lastReply: string;
  deps: Deps;
  genai: MemoryGenAI;
  // Which scripted reply each model call used, by label and the user turn it happened in, in order.
  consumed: Consumed[];
  user: User;
  // The Word export of a test document, through the same service function the export route calls.
  // The error the last turn was refused with (a `user` step that allowed it), when it was.
  lastError: { status?: number; code?: string } | null;
  exportDocument: (iterationId: string) => Promise<ExportedDocument>;
  // The run card as the session run route gives it now, the last runInChat's response, and every request the fake
  // document agents were sent, in order.
  runSetup: () => Promise<SkillSessionRunSetup>;
  lastRun: SkillSessionRunResponse | null;
  agentsRequests: GenerationRequest[];
}

// One unit the fake document agents write for a requested section.
export interface WrittenUnit {
  status: string;
  contentMd: string;
  note?: string;
  citations?: { sourceId: string; locator: string }[];
}
export type UnitWriter = (section: GenerationRequest["sections"][number], request: GenerationRequest) => WrittenUnit;
type RunBody = Partial<SkillSessionRunRequest> | ((ctx: Ctx) => Partial<SkillSessionRunRequest> | Promise<Partial<SkillSessionRunRequest>>);

// By default each section is written and cited from the run's first source.
const WRITE_CITED: UnitWriter = (section, request) => {
  const source = request.inlineSources?.[0];
  return { status: "FILLED_CITED", contentMd: `${section.heading} from the synthetic sources.`, citations: source ? [{ sourceId: source.id, locator: `${source.title} §1` }] : [] };
};

export type AcceptIds = string[] | ((ctx: Ctx) => string[]);
// The scripted model: replies are labelled, queued by the harness and consumed in order when generate() runs, and each
// consumption is recorded with the turn it happened in, so a scenario can say which reply a turn used. A reply queued for
// a request that is refused before generation is dropped by the harness (Scenario.say), never left for the next turn.
export interface Queued {
  label: string;
  reply: ModelReply;
}
export interface Labelled {
  reply: ModelReply;
  label?: string;
}
export interface Consumed {
  turn: number;
  label: string;
}
class ScriptedModel extends MemoryGenAI {
  readonly queue: Queued[] = [];
  readonly consumed: Consumed[] = [];
  // The number of the user turn being played (0 before the first).
  turn = 0;

  override async generate(request: GenerateRequest): Promise<string> {
    this.requests.push(request);
    const next = this.queue.shift();
    if (!next) throw new Error("MemoryGenAI: no scripted reply");
    this.consumed.push({ turn: this.turn, label: next.label });
    if (next.reply instanceof Error) throw next.reply;
    return typeof next.reply === "string" ? next.reply : JSON.stringify(next.reply);
  }
}

export type ModelReply = Record<string, unknown> | string | Error;

export type Step =
  | { step: "user"; text: string; files: ScenarioFile[]; mayFail: boolean; accept?: AcceptIds }
  | { step: "model"; reply: ModelReply; label?: string }
  | { step: "run"; output: string; body: Partial<SkillIterationRequest> }
  | { step: "runInChat"; body: RunBody; write: UnitWriter }
  | { step: "expect"; check: (ctx: Ctx) => void | Promise<void> };

export const user = (text: string, files: ScenarioFile[] = []): Step => ({ step: "user", text, files, mayFail: false });
// A user step whose turn may be refused (the model failed and nothing could be drafted): the refusal is not thrown but
// kept in `ctx.lastError`, and the reason code is in `ctx.reasons`.
export const userMayFail = (text: string, files: ScenarioFile[] = []): Step => ({ step: "user", text, files, mayFail: true });
// A card answer: the colleague accepts the entries with these ids. The turn may be refused (a stale or foreign id).
export const userAnswering = (accept: AcceptIds, text = ""): Step => ({ step: "user", text, files: [], mayFail: true, accept });
// `label` names the reply in ctx.consumed; the default is "reply N" in the order the scenario scripted them.
export const model = (reply: ModelReply, label?: string): Step => ({ step: "model", reply, label });
export const run = (output = "", body: Partial<SkillIterationRequest> = {}): Step => ({ step: "run", output, body });
export const runInChat = (body: RunBody = {}, write: UnitWriter = WRITE_CITED): Step => ({ step: "runInChat", body, write });
export const expectThat = (check: (ctx: Ctx) => void | Promise<void>): Step => ({ step: "expect", check });

function capturedLine(arg: unknown): LogLine | null {
  try {
    const parsed = JSON.parse(String(arg)) as LogLine;
    return typeof parsed.at === "string" && parsed.at.startsWith("skill-sessions/") ? parsed : null;
  } catch {
    return null;
  }
}

function reasonsIn(logs: readonly LogLine[]): string[] {
  return logs.flatMap((line) => [...(line.reasons ?? []), ...(line.reason ? [line.reason] : [])]);
}

function formOf(file: ScenarioFile): FormData {
  const form = new FormData();
  const data = typeof file.data === "string" ? new TextEncoder().encode(file.data) : new Uint8Array(file.data);
  form.set("file", new File([data], file.name, { type: "application/octet-stream" }));
  form.set("kind", file.kind ?? "reference");
  return form;
}

// The state a scenario plays against: one skill session with its stores, the scripted model and the log capture.
class Scenario {
  readonly genai = new ScriptedModel();
  private scripted = 0;
  readonly deps: Deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: this.genai, now: () => NOW });
  readonly logs: LogLine[] = [];
  private sessionId = "";
  private skillId = "";
  lastError: Ctx["lastError"] = null;
  lastRun: SkillSessionRunResponse | null = null;
  readonly agentsRequests: GenerationRequest[] = [];

  async start(): Promise<void> {
    const { session, skill } = await startSkillSession(this.deps, COLLEAGUE);
    this.sessionId = session.id;
    this.skillId = skill.id;
  }

  script(reply: ModelReply, label?: string): Queued {
    this.scripted += 1;
    const queued = { label: label ?? `reply ${this.scripted}`, reply };
    this.genai.queue.push(queued);
    return queued;
  }

  async say(text: string, files: ScenarioFile[], replies: readonly Labelled[], mayFail: boolean, accept: AcceptIds = []): Promise<void> {
    const ids = typeof accept === "function" ? accept(await this.context()) : accept;
    for (const file of files) await uploadSkillFile(this.deps, COLLEAGUE, this.skillId, formOf(file));
    this.genai.turn += 1;
    const queued = (replies.length ? replies : [{ reply: QUIET_TURN, label: "quiet" }]).map((entry) => this.script(entry.reply, entry.label));
    const before = this.genai.requests.length;
    this.lastError = null;
    try {
      await postSessionMessage(this.deps, COLLEAGUE, this.sessionId, SkillChatRequest.parse({ text, model: CHAT_MODEL, accept: ids }));
    } catch (error) {
      if (!mayFail) throw error;
      this.lastError = { status: (error as { status?: number }).status, code: (error as { code?: string }).code };
    }
    const unused = queued.filter((entry) => this.genai.queue.includes(entry));
    // A request refused before generation (a stale or foreign card id) leaves its replies unread: drop them, so the next
    // turn reads its own. One that reached generation must have used every reply scripted for it.
    if (this.genai.requests.length === before) this.genai.queue.splice(0, this.genai.queue.length, ...this.genai.queue.filter((entry) => !queued.includes(entry)));
    else if (unused.length) throw new Error(`turn ${this.genai.turn} left scripted replies unread: ${unused.map((entry) => entry.label).join(", ")}`);
  }

  async runDocument(output: string, body: Partial<SkillIterationRequest>): Promise<void> {
    await runIteration(this.deps, COLLEAGUE, this.skillId, SkillIterationRequest.parse({ model: DEFAULT_DOCUMENT_MODEL, output, ...body }));
  }

  // A document agents client that answers every request with one unit per requested section, then done.
  private agents(write: UnitWriter): AgentsClient {
    const sent = this.agentsRequests;
    return {
      async *generate(request) {
        const run = request as GenerationRequest;
        sent.push(run);
        const base = { contract: CONTRACT, version: "1", runId: `run-${sent.length}`, correlationId: run.correlationId };
        for (const [index, section] of run.sections.entries()) {
          const unit = { sectionId: section.id, heading: section.heading, citations: [], ...write(section, run) };
          yield { ...base, seq: index + 1, type: "unit", agent: `${section.id}_writer`, sectionId: section.id, data: { index, total: run.sections.length, unit } } as unknown as Envelope;
        }
        yield { ...base, seq: run.sections.length + 1, type: "done", agent: "orchestrator", data: { documentId: run.documentId, generated: run.sections.length, byStatus: {}, partial: false } } as unknown as Envelope;
      },
    };
  }

  async runInChat(body: RunBody, write: UnitWriter): Promise<void> {
    const resolved = typeof body === "function" ? await body(await this.context()) : body;
    this.lastRun = await runInSession(this.deps, COLLEAGUE, this.sessionId, SkillSessionRunRequest.parse(resolved), { client: this.agents(write), log: () => undefined });
  }

  async context(): Promise<Ctx> {
    const skill = (await this.deps.skills.get(this.skillId))!;
    const messages = await this.deps.skills.messages(this.skillId);
    const assistantTexts = messages.filter((message) => message.role === "assistant").map((message) => message.text);
    return {
      skill,
      messages,
      intake: intakeOf(skill, messages),
      readiness: readinessOf(skill),
      logs: [...this.logs],
      reasons: reasonsIn(this.logs),
      asked: askedCountsFrom(messages),
      assistantTexts,
      lastReply: assistantTexts.at(-1) ?? "",
      deps: this.deps,
      genai: this.genai,
      consumed: [...this.genai.consumed],
      user: COLLEAGUE,
      lastError: this.lastError,
      runSetup: () => sessionRunSetup(this.deps, COLLEAGUE, this.sessionId),
      lastRun: this.lastRun,
      agentsRequests: [...this.agentsRequests],
      exportDocument: async (iterationId) => {
        const exported = await exportTestDocument(this.deps, COLLEAGUE, this.skillId, iterationId);
        const parts = unzipBounded(new Uint8Array(exported.data))!;
        return { xml: new TextDecoder().decode(parts["word/document.xml"]), parts, report: { ...exported.report } };
      },
    };
  }
}

// A user step waits for the model steps that follow it, then is played with them as its scripted replies.
async function play(scenario: Scenario, steps: readonly Step[]): Promise<void> {
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (step.step === "user") {
      const replies: Labelled[] = [];
      while (steps[index + 1]?.step === "model") {
        const next = steps[++index] as Extract<Step, { step: "model" }>;
        replies.push({ reply: next.reply, label: next.label });
      }
      await scenario.say(step.text, step.files, replies, step.mayFail, step.accept);
    } else if (step.step === "model") scenario.script(step.reply, step.label);
    else if (step.step === "run") await scenario.runDocument(step.output, step.body);
    else if (step.step === "runInChat") await scenario.runInChat(step.body, step.write);
    else await step.check(await scenario.context());
  }
}

// Plays the steps in order and returns the final context. Console output of the service is silenced; its
// `skill-sessions/` warnings are captured as log lines.
export async function runScenario(steps: readonly Step[]): Promise<Ctx> {
  const scenario = new Scenario();
  // Both the warnings (turn drift) and the errors (turn failures) carry reason-coded JSON lines.
  const capture = (arg: unknown): void => {
    const line = capturedLine(arg);
    if (line) scenario.logs.push(line);
  };
  const warn = vi.spyOn(console, "warn").mockImplementation(capture);
  const error = vi.spyOn(console, "error").mockImplementation(capture);
  try {
    await scenario.start();
    await play(scenario, steps);
    // Every reply the scenario scripted was read by some model call: a reply left over was meant for a turn that never
    // asked for it.
    const left = scenario.genai.queue.map((entry) => entry.label);
    if (left.length) throw new Error(`scripted replies never consumed: ${left.join(", ")}`);
    return await scenario.context();
  } finally {
    warn.mockRestore();
    error.mockRestore();
  }
}
