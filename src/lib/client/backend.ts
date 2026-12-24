// Browser client for the web app's /api routes. Types mirror the route schemas
// in src/shared/api field for field, snake_case included, so a server change
// surfaces as a TypeScript error here. Same-origin requests keep the httpOnly
// session cookie working.

import type { SkillChatResponse } from "@/shared/api/chat";
import type { IntakeDecisionKind, IntakeItemId, IntakeState } from "@/shared/api/skills";
import type { TranscriptFormat } from "@/shared/api/sessions";
import { trackRequest } from "./activity";
import { errorFromBody } from "./transport";

const API = "/api";

export type BackendPersona =
  | "document-creator"
  | "skill-creator"
  | "skills-creator"
  | "administrator"
  | "system-admin"
  | "business-admin";

export type AuthMode = "ping" | "dev" | "iap";

export interface AuthConfig {
  mode: AuthMode;
  login_url: string;
  logout_url: string;
  // Present when the backend allows the email + password form beside corporate SSO.
  password_login?: boolean;
  // "demo" when AI replies are simulated offline (server/genai/mode.ts).
  ai_mode?: "vertex" | "key" | "demo";
  // The demo personas, listed on the login page for a local demo.
  demo_accounts?: { email: string; name: string; role: string }[];
}

export interface BackendUser {
  email: string;
  name: string;
  persona: BackendPersona;
  role: string;
  initials: string;
}

export interface LoginResponse {
  user: BackendUser;
  allowed_pages: string[];
  allowed_actions: string[];
  default_page: string;
  expires_at?: string | null;
  // Echoed as X-CSRF-Token on every cookie-authenticated POST/PUT/DELETE.
  csrf?: string;
}

export interface StatItem {
  key: string;
  label: string;
  value: number;
}

export interface BackendDocumentSummary {
  id: string;
  title: string;
  meta: string;
  status: string;
  skill_id: string;
  skill_version: string;
  owner?: string;
}

export interface BackendSkillSummary {
  id: string;
  name: string;
  meta: string;
  status: string;
  blocked: boolean;
  testing_passed?: boolean;
  returned_by?: string;
  /** "orchestration" or "sub". */
  skill_type?: string;
}

export interface BackendUserSummary {
  email: string;
  name: string;
  role: string;
  skill_count: number;
  doc_count: number;
  is_online: boolean;
  status?: string;
  persona?: string;
}

export interface ActivityItem {
  at: string;
  who: string;
  text: string;
  at_iso?: string;
}

export interface TestSuiteSummary {
  skills_with_run: number;
  allowed: number;
  disallowed: number;
}

export interface SkillUsage {
  skill_id: string;
  name: string;
  doc_count: number;
  approved_count: number;
}

export type FavoriteKind = "doc" | "skill";

export interface FavoriteItem {
  kind: FavoriteKind;
  id: string;
  title: string;
  status: string;
}

export type NotificationTone = "success" | "warning" | "danger" | "info";

export interface AppNotification {
  id: string;
  skill_id: string;
  skill_name: string;
  title: string;
  body: string;
  tone?: NotificationTone;
  href: string;
  created_at: string;
  read: boolean;
  // The step this notice asked for has been taken; `stage` is where things are now.
  done?: boolean;
  stage?: string;
}

export interface NotificationList {
  unread_count: number;
  items: AppNotification[];
}

export interface HomeResponse {
  persona: BackendPersona;
  role: string;
  name: string;
  initials: string;
  greeting: string;
  kicker: string;
  lede: string;
  allowed_pages: string[];
  allowed_actions: string[];
  stats: StatItem[];
  documents: BackendDocumentSummary[] | null;
  skills: BackendSkillSummary[] | null;
  users: BackendUserSummary[] | null;
  recent_activity: ActivityItem[] | null;
  top_skills_usage: SkillUsage[] | null;
  test_suite: TestSuiteSummary | null;
  ops_metrics: Record<string, string> | null;
  favorites: FavoriteItem[];
  publish_queue?: BackendSkillSummary[] | null;
  recent_decisions?: ActivityItem[] | null;
}

export interface SkillSection {
  name: string;
  content: string;
  /** Structured settings stored under the section's anchor, `sub_skill` among them. */
  metadata?: Record<string, unknown> | null;
}

export interface SkillComment {
  id: string;
  author_name: string;
  author_email?: string;
  body: string;
  status: string;
  parent_id: string;
  iteration_id?: string;
  page?: number;
  section?: string;
  section_id?: string;
  created_at?: string;
}

// Where a comment is: a page and the section heading on it, and the section's id on a document the agents wrote
// as sections (lib/sampleRun.ts).
export type CommentAnchor = { page: number; section: string; section_id?: string };

// The Skill Builder's test panel (GET /api/skills/{id}/test-run; shared/api/skills.ts SkillTestRun).
export type SkillTestRun = import("@/shared/api/skills").SkillTestRun;
// One section's sources and the output example (GET /api/skills/{id}/sections/{sectionId}/sources and /example).
export type SkillSectionSources = import("@/shared/api/skills").SkillSectionSources;
export type SkillExample = import("@/shared/api/skills").SkillExample;
export type SkillPreRun = import("@/shared/api/skills").SkillPreRun;
export type SubSkillPackageEntry = import("@/shared/api/skills").SubSkillPackageEntry;
export type SkillPreRunQuestion = import("@/shared/api/skills").SkillPreRunQuestion;

// The MVP feedback loop (GET /api/skills/{id}/feedback; shared/api/skills.ts SkillFeedbackView).
export type SkillFeedbackView = import("@/shared/api/skills").SkillFeedbackView;
export type SkillFeedbackItem = import("@/shared/api/skills").SkillFeedbackItem;
export type FeedbackRevision = import("@/shared/api/skills").FeedbackRevision;

// A test run's options with the document agents: answers to the skill's inputs, and sections of an earlier
// document to regenerate.
export interface SkillTestRunOptions {
  answers?: Record<string, string>;
  // The answers to the skill's structuring questions, by question.
  structuring?: Record<string, string>;
  // The free-text test case, sent to the agents as the author's instructions.
  test_inputs?: string;
  section_ids?: string[];
  base_iteration?: string;
  // The template file the run follows, when it has more than one (SkillPreRun.templates).
  template?: string;
  // With the document agents: the input documents the run reads, by file name. None is all of them.
  input_files?: string[];
}

export interface SkillDetail {
  id: string;
  /** The skill's current row version, on the owner's own read; send it back as expected_row_version. */
  row_version?: number;
  name: string;
  kind: string;
  document_type: string;
  description: string;
  owner: string;
  status: string;
  version: string;
  sections: SkillSection[];
  eval_passed: boolean;
  eval_note: string;
  approved_by: string;
  suite_allowed: boolean | null;
  suite_note: string;
  suite_ran_at: string;
  department?: string;
  instructions?: string;
  skill_type?: string;
  model?: string;
  restrict_sources?: boolean;
  guardrails?: string;
  criteria?: string;
  do_not_use?: string;
  trigger_phrases?: string[];
  create_step?: number;
  template_tables?: string[];
  /** On a sub skill made for an orchestration skill's section: that skill's id. */
  part_of?: string;
  /** An orchestration skill's sub skills by section. */
  sub_skill_package?: SubSkillPackageEntry[];
  /** On a sub skill in an orchestration skill's package: that skill's name. */
  package_of_name?: string;
  files?: { id: string; name: string; kind: string; stage: string; size: number; uploaded_by?: string }[];
  iterations?: {
    id: string;
    output: string;
    rules?: string;
    guardrails?: string;
    criteria?: string;
    model?: string;
    generated_by?: string;
    test_inputs?: string;
    input_files?: string[];
    template?: string;
    /** The tester who generated it; absent on the creator's own runs. */
    generated_by_email?: string;
    /** The skill version label the document was written for; empty on older rows. */
    generated_for?: string;
    /** Each input document of the run with its stored revision (shared/api/skills.ts SkillIteration). */
    input_record?: { id: string; file_id: string; size: number }[];
    created_at: string;
    /** "agents" when the document agents wrote it as sections. */
    engine?: string;
    /** The conduct prompt version that wrote it, for example "test-writer/2+gov/3"; absent for a supplied output. */
    prompt_version?: string;
    /** The sections as units (lib/sampleRun.ts SampleUnit), read with readSampleUnits. */
    units?: unknown[];
    answers?: Record<string, string>;
    /** The answers to the skill's structuring questions, by question; empty for a viewer who may not see answers. */
    structuring_answers?: Record<string, string>;
    /** The input documents the run was told to read, when it was given a choice. */
    input_selection?: string[];
    source_ids?: string[];
    based_on?: string;
    regenerated_sections?: string[];
    stop?: { code: string; message: string; nextSectionId?: string };
    /** An older run that went to the model path because these input documents were not readable as text. */
    fallback?: { code: string; files: string[] };
    /** What a run with the document agents did with its input documents (lib/sampleRun.ts SampleInputNotes). */
    input_notes?: Record<string, string[]>;
  }[];
  testers?: { email: string; name: string; status: string; verdict: string }[];
  comments?: SkillComment[];
  /** Test document (iteration id) the creator attached when submitting for review. */
  publication_document?: string;
  /** Who sent the skill back to Draft for revisions: "sme", "business-admin", or empty. */
  returned_by?: string;
  messages?: SkillChatMessage[];
  verbatim_text?: string;
  skill_markdown?: string;
  missing_fields?: string[];
  intake_missing?: string[];
  /** The Skill Builder's intake checklist; absent for testers (shared/api/skills.ts IntakeState). */
  intake?: IntakeState;
  /** The model an SME tester's test runs must use; empty means the default. */
  tester_model?: string;
  conversation_summary?: string;
  name_conflict?: string;
  duplicate_of?: string;
  session_id?: string;
  artifact_name?: string;
}

/** A published skill in the skills library (GET /api/library/skills). */
export interface LibrarySkill {
  id: string;
  name: string;
  description: string;
  document_type: string;
  skill_type: string;
  department: string;
  version: string;
  owner: string;
  approved_by: string;
  section_count: number;
}

export interface SkillMatch {
  id: string;
  name: string;
  description: string;
  status: string;
  owner: string;
}

export interface SkillSessionSummary {
  session_id: string;
  skill_id: string;
  status: string;
  created_at: string;
  last_active_at: string;
  summary: string;
  skill_name: string;
  skill_status: string;
}

export interface SkillWritePayload {
  /** The row version the edit was made from (SkillDetail.row_version); a stale one is refused with 409 stale_skill. */
  expected_row_version?: number;
  name?: string;
  description?: string;
  department?: string;
  instructions?: string;
  guardrails?: string;
  criteria?: string;
  skill_type?: string;
  model?: string;
  restrict_sources?: boolean;
  document_type?: string;
  sections?: SkillSection[];
}

export interface SkillSessionDetail extends SkillSessionSummary {
  owner_email: string;
  skill: SkillDetail;
}

export interface SkillSessionMessages {
  session_id: string;
  skill_id: string;
  messages: SkillChatMessage[];
}

export type SkillSessionChatResponse = SkillChatResponse;

// One line of the Builder chat; a test run from the chat writes one with kind "run" and its summary.
export interface SkillChatMessage {
  role: string;
  text: string;
  created_at: string;
  kind?: string;
  run?: SkillRunSummary;
  // The reply's suggestions (one with action "run" offers running the skill from the chat) and the changes it holds
  // for a yes, each with its id and state: the cards under the reply (components/SkillTurnCards.tsx).
  suggestions?: import("@/shared/api/skills").TurnSuggestion[];
  pending_confirmations?: import("@/shared/api/skills").TurnPendingConfirmation[];
}

// Running the skill from the chat (GET and POST /api/skill-sessions/{id}/run; shared/api/sessions.ts).
export type SkillRunSummary = import("@/shared/api/skills").SkillRunSummary;
export type SkillSessionRunSetup = import("@/shared/api/sessions").SkillSessionRunSetup;
export type SkillRunResult = import("@/shared/api/sessions").SkillRunResult;
export type SkillRunDecision = import("@/shared/api/sessions").SkillRunDecision;

export interface SkillSessionRunPayload extends SkillTestRunOptions {
  model?: string;
}

export interface SkillSessionRunResponse {
  session_id: string;
  skill_id: string;
  result: SkillRunResult;
  message: SkillChatMessage;
  messages: SkillChatMessage[];
  skill: SkillDetail;
}

export interface BackendDocumentDetail {
  id: string;
  title: string;
  kicker: string;
  type: string;
  skill_id: string;
  skill_version: string;
  status: string;
  version: number;
  access: string;
  owner: string;
  updated_label: string;
  read_only: boolean;
  bootstrapped: boolean;
  /** Generated text, empty until the author generates the document. */
  output?: string;
  model?: string;
  generated_at?: string;
}

// Full-page navigations to an auth route (logout), never fetch.
export function browserAuthUrl(apiPath: string, next?: string | null): string {
  const url = new URL(apiPath, window.location.origin);
  if (next) url.searchParams.set("next", next);
  return `${url.pathname}${url.search}`;
}

export const DOCUMENTS_UNAVAILABLE = "Document generation is not available yet.";

interface CanvasDocument {
  id: string;
  skillId: string;
  skillRev: string;
  modelId: string;
  createdAt: string;
  owner?: string;
  title?: string;
}

interface CanvasUnit {
  sectionId: string;
  heading: string;
  contentMd: string;
  status: string;
}

interface CanvasDetail {
  doc: CanvasDocument;
  units: CanvasUnit[];
  skill: { title: string; sections: { id: string; heading: string }[] };
}

function documentStatus(counts: Record<string, number>): string {
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return total > 0 && counts.APPROVED === total ? "approved" : "draft";
}

function documentOutput(detail: CanvasDetail): string {
  const bySection = new Map(detail.units.map((unit) => [unit.sectionId, unit]));
  return detail.skill.sections
    .map((section) => bySection.get(section.id))
    .filter((unit): unit is CanvasUnit => Boolean(unit?.contentMd))
    .map((unit) => `## ${unit.heading}\n\n${unit.contentMd}`)
    .join("\n\n");
}

function toDocumentDetail(detail: CanvasDetail): BackendDocumentDetail {
  const output = documentOutput(detail);
  const approved = detail.units.length > 0 && detail.units.every((unit) => unit.status === "APPROVED");
  return {
    id: detail.doc.id,
    title: detail.doc.title || detail.skill.title,
    kicker: "DocGen",
    type: "Document",
    skill_id: detail.doc.skillId,
    skill_version: detail.doc.skillRev,
    status: approved ? "approved" : "draft",
    version: 1,
    access: "Project team",
    owner: detail.doc.owner ?? "",
    updated_label: output ? "Generated" : "Created",
    read_only: false,
    bootstrapped: false,
    output,
    model: detail.doc.modelId,
    ...(output ? { generated_at: detail.doc.createdAt } : {}),
  };
}

export class BackendError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly field: string | null;
  readonly existingName: string | null;
  readonly missingFields: string[];

  constructor(
    message: string,
    status: number,
    code: string | null = null,
    field: string | null = null,
    existingName: string | null = null,
    missingFields: string[] = []
  ) {
    super(message);
    this.name = "BackendError";
    this.status = status;
    this.code = code;
    this.field = field;
    this.existingName = existingName;
    this.missingFields = missingFields;
  }
}

// The file name a download response gives (Content-Disposition, RFC 5987 or plain), or the fallback.
export function attachmentFileName(header: string | null, fallback: string): string {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header ?? "")?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return fallback;
    }
  }
  return /filename="([^"]+)"/i.exec(header ?? "")?.[1] ?? fallback;
}

// Fired on `window` when any backend call other than sign-in itself comes
// back 401. AuthContext listens and ends the client session, so an expired
// cookie is caught on the next request instead of the next full reload.
export const UNAUTHENTICATED_EVENT = "docforge:unauthenticated";

// Per-session CSRF token from /auth/login or /auth/me. The backend rejects a
// cookie-authenticated mutating request that does not echo it, so this is
// attached automatically below; callers never handle it.
let csrfToken: string | null = null;

export function authHeaders(): Record<string, string> {
  return csrfToken ? { "X-CSRF-Token": csrfToken } : {};
}

function rememberCsrf(res: LoginResponse): LoginResponse {
  if (res.csrf) csrfToken = res.csrf;
  return res;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (!SAFE_METHODS.has(method) && csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  const pending = fetch(`${API}${path}`, {
    ...init,
    credentials: "include",
    headers,
  });
  // Background polls and session checks never light the progress bar; everything else does when slow.
  const quiet = method === "GET" && (path.startsWith("/notifications") || path === "/auth/me");
  const res = await (quiet ? pending : trackRequest(pending));

  if (res.status === 401 && path !== "/auth/login" && typeof window !== "undefined") {
    window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const error = errorFromBody(body, res.status);
    throw new BackendError(error.message, res.status, error.code, error.field, error.existingName, error.missingFields);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function send<T>(path: string, method: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return request<T>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

export const backend = {
  // --- Auth (DF-3) ------------------------------------------------------
  authConfig(): Promise<AuthConfig> {
    return request<AuthConfig>("/auth/config");
  },

  login(email: string, password: string): Promise<LoginResponse> {
    return send<LoginResponse>("/auth/login", "POST", { email, password }).then(
      rememberCsrf
    );
  },

  // Exchanges the IAP assertion the load balancer adds to this request.
  iapLogin(): Promise<LoginResponse> {
    return send<LoginResponse>("/auth/iap", "POST", {}).then(rememberCsrf);
  },

  me(): Promise<LoginResponse> {
    return request<LoginResponse>("/auth/me").then(rememberCsrf);
  },

  logout(): Promise<void> {
    return request<void>("/auth/logout", { method: "POST" }).then(() => {
      csrfToken = null;
    });
  },

  // --- Landing page (DF-7 / DF-24) ---------------------------------
  home(): Promise<HomeResponse> {
    return request<HomeResponse>("/home");
  },

  favorites(): Promise<{ favorites: FavoriteItem[] }> {
    return request<{ favorites: FavoriteItem[] }>("/home/favorites");
  },

  setFavorite(kind: FavoriteKind, id: string, favorite: boolean): Promise<{ favorites: FavoriteItem[] }> {
    return send<{ favorites: FavoriteItem[] }>("/home/favorites", "PUT", { kind, id, favorite });
  },

  // --- Skill Creation sessions (DF-8) ----------------------------------
  createSkillSession(): Promise<SkillSessionDetail> {
    return send<SkillSessionDetail>("/skill-sessions", "POST", {});
  },

  listSkillSessions(): Promise<SkillSessionSummary[]> {
    return request<SkillSessionSummary[]>("/skill-sessions");
  },

  getSkillSession(sessionId: string): Promise<SkillSessionDetail> {
    return request<SkillSessionDetail>(`/skill-sessions/${encodeURIComponent(sessionId)}`);
  },

  listSkillSessionMessages(sessionId: string): Promise<SkillSessionMessages> {
    return request<SkillSessionMessages>(
      `/skill-sessions/${encodeURIComponent(sessionId)}/messages`
    );
  },

  // accept and decline: ids of the last reply's entries the colleague answers by card (a card's Accept, Yes, No or
  // Not now); with either, text may be empty.
  postSkillSessionMessage(
    sessionId: string,
    payload: { text: string; model: string; retry?: boolean; accept?: string[]; decline?: string[] }
  ): Promise<SkillSessionChatResponse> {
    return send<SkillSessionChatResponse>(
      `/skill-sessions/${encodeURIComponent(sessionId)}/messages`,
      "POST",
      payload
    );
  },

  skillSessionRunSetup(sessionId: string): Promise<SkillSessionRunSetup> {
    return request<SkillSessionRunSetup>(`/skill-sessions/${encodeURIComponent(sessionId)}/run`);
  },

  runSkillInSession(sessionId: string, payload: SkillSessionRunPayload): Promise<SkillSessionRunResponse> {
    return send<SkillSessionRunResponse>(`/skill-sessions/${encodeURIComponent(sessionId)}/run`, "POST", payload);
  },

  // The Builder conversation as a file (GET /skill-sessions/{id}/transcript), with the name the server gives it.
  async skillSessionTranscript(sessionId: string, format: TranscriptFormat): Promise<{ blob: Blob; fileName: string }> {
    const res = await trackRequest(
      fetch(`${API}/skill-sessions/${encodeURIComponent(sessionId)}/transcript?format=${format}`, { credentials: "include" })
    );
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const error = errorFromBody(body, res.status);
      throw new BackendError(error.message, res.status, error.code, error.field, error.existingName, error.missingFields);
    }
    return { blob: await res.blob(), fileName: attachmentFileName(res.headers.get("content-disposition"), `conversation.${format}`) };
  },

  // --- Skill drafts ---------------------------------------------------------
  createSkill(payload: {
    name: string;
    kind?: string;
    document_type?: string;
    description?: string;
    sections?: SkillSection[];
    department?: string;
    instructions?: string;
    skill_type?: string;
    model?: string;
  }): Promise<SkillDetail> {
    return send<SkillDetail>("/skills", "POST", payload);
  },

  getSkill(id: string): Promise<SkillDetail> {
    return request<SkillDetail>(`/skills/${encodeURIComponent(id)}`);
  },

  updateSkill(id: string, payload: SkillWritePayload): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}`, "PATCH", payload);
  },

  // The owner's decision on one intake item; the reply is the recomputed intake state.
  recordIntakeDecision(id: string, item: IntakeItemId, decision: IntakeDecisionKind, turn?: number): Promise<IntakeState> {
    return send<IntakeState>(`/skills/${encodeURIComponent(id)}/intake`, "POST", { item, decision, ...(turn === undefined ? {} : { turn }) });
  },

  similarSkills(name: string, description = ""): Promise<SkillMatch[]> {
    const params = new URLSearchParams();
    if (name) params.set("name", name);
    if (description) params.set("description", description);
    const query = params.toString();
    return request<SkillMatch[]>(`/skills/similar${query ? `?${query}` : ""}`);
  },

  shareSkill(id: string, emails: string[]): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/testers`, "POST", { emails });
  },

  skillTasks(): Promise<SkillDetail[]> {
    return request<SkillDetail[]>("/skills/testing-tasks");
  },

  searchUsers(q: string): Promise<{ email: string; name: string; role: string }[]> {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    const query = params.toString();
    return request(`/users${query ? `?${query}` : ""}`);
  },

  uploadSkillFile(
    id: string,
    file: File,
    options?: { kind?: string; stage?: string; onConflict?: "cancel" | "replace" | "keep"; kindChosen?: boolean }
  ): Promise<SkillDetail> {
    const body = new FormData();
    body.append("file", file);
    body.append("kind", options?.kind ?? "reference");
    body.append("stage", options?.stage ?? "creation");
    body.append("on_conflict", options?.onConflict ?? "cancel");
    if (options?.kindChosen) body.append("kind_chosen", "1");
    return request<SkillDetail>(`/skills/${encodeURIComponent(id)}/files`, {
      method: "POST",
      body,
    });
  },

  // Change what an uploaded file is for (input, template, output file, validation); the reply is the whole skill.
  updateSkillFileKind(id: string, fileId: string, kind: string, stage?: string): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, "PATCH", { kind, ...(stage ? { stage } : {}) });
  },

  removeSkillFile(id: string, fileId: string): Promise<SkillDetail> {
    return request<SkillDetail>(`/skills/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, {
      method: "DELETE",
    });
  },

  runSkillIteration(
    id: string,
    payload: { rules?: string; guardrails?: string; criteria?: string; output?: string; model?: string; test_inputs?: string } & SkillTestRunOptions
  ): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/iterations`, "POST", payload);
  },

  skillSectionSources(id: string, sectionId: string, occurrence?: number): Promise<SkillSectionSources> {
    const query = occurrence === undefined ? "" : `?occurrence=${occurrence}`;
    return request<SkillSectionSources>(`/skills/${encodeURIComponent(id)}/sections/${encodeURIComponent(sectionId)}/sources${query}`);
  },

  skillExample(id: string): Promise<SkillExample> {
    return request<SkillExample>(`/skills/${encodeURIComponent(id)}/example`);
  },

  skillTestRun(id: string): Promise<SkillTestRun> {
    return request<SkillTestRun>(`/skills/${encodeURIComponent(id)}/test-run`);
  },

  createSectionSubSkill(id: string, sectionIndex: number): Promise<{ skill: SkillDetail; sub_skill_id: string; session_id: string }> {
    return send<{ skill: SkillDetail; sub_skill_id: string; session_id: string }>(`/skills/${encodeURIComponent(id)}/sub-skills`, "POST", { section_index: sectionIndex });
  },

  skillTestRunQuestions(id: string, testInputs = "", answers: Record<string, string> = {}): Promise<SkillPreRun> {
    return send<SkillPreRun>(`/skills/${encodeURIComponent(id)}/test-run/questions`, "POST", { test_inputs: testInputs, answers });
  },

  addSkillComment(id: string, body: string, iterationId: string, anchor?: CommentAnchor): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/comments`, "POST", {
      body,
      iteration_id: iterationId,
      ...(anchor ?? {}),
    });
  },

  replyToSkillComment(
    id: string,
    commentId: string,
    body: string,
    status: "resolved" | "outstanding",
  ): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}/reply`, "POST", {
      body,
      status,
    });
  },

  setSkillCommentStatus(id: string, commentId: string, status: "resolved" | "outstanding" | "open"): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, "POST", {
      status,
    });
  },

  skillFeedback(id: string): Promise<SkillFeedbackView> {
    return request<SkillFeedbackView>(`/skills/${encodeURIComponent(id)}/feedback`);
  },

  setSkillFeedbackState(id: string, commentId: string, feedback: "new" | "selected" | "dismissed"): Promise<SkillFeedbackView> {
    return send<SkillFeedbackView>(`/skills/${encodeURIComponent(id)}/feedback/comments/${encodeURIComponent(commentId)}`, "POST", { feedback });
  },

  // One Builder turn on the server (up to about two minutes); no comment ids means the selected ones.
  incorporateSkillFeedback(id: string, direction: string, commentIds: string[] = []): Promise<SkillFeedbackView> {
    return send<SkillFeedbackView>(`/skills/${encodeURIComponent(id)}/feedback/incorporate`, "POST", {
      comment_ids: commentIds,
      direction,
    });
  },

  decideSkillFeedbackRevision(id: string, revisionId: string, decision: "accept" | "discard"): Promise<SkillFeedbackView> {
    return send<SkillFeedbackView>(`/skills/${encodeURIComponent(id)}/feedback/revisions/${encodeURIComponent(revisionId)}`, "POST", { decision });
  },

  skillFileUrl(id: string, fileId: string, options?: { view?: boolean }): string {
    const path = `/skills/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`;
    return `${API}${path}${options?.view ? "?view=1" : ""}`;
  },

  // With a verdict, finishing the test and recording the outcome is one call and one notice.
  completeSkillTest(id: string, verdict = ""): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/testing/complete`, "POST", { verdict });
  },

  submitSkillVerdict(id: string, verdict: string): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/testing/verdict`, "POST", { verdict });
  },

  submitSkillForPublication(id: string, documentId: string): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/publication`, "POST", { document_id: documentId });
  },

  // --- Documents ------------------------------------------------------------
  async documentSkills(): Promise<BackendSkillSummary[]> {
    const [live, studio] = await Promise.all([
      this.listSkills().catch(() => [] as BackendSkillSummary[]),
      request<{ skills: { id: string; title: string; version: string; status?: string }[] }>("/studio/skills").catch(() => ({ skills: [] })),
    ]);
    const published = live.filter((skill) => skill.status === "published");
    const seen = new Set(published.map((skill) => skill.id));
    for (const skill of studio.skills) {
      if (seen.has(skill.id) || (skill.status ?? "published") !== "published") continue;
      published.push({
        id: skill.id,
        name: skill.title,
        meta: `v${skill.version}`,
        status: "published",
        blocked: false,
      });
    }
    return published.sort((a, b) => a.name.localeCompare(b.name));
  },

  listSkills(q?: string): Promise<BackendSkillSummary[]> {
    const needle = q?.trim();
    const path = needle ? `/skills?q=${encodeURIComponent(needle)}` : "/skills";
    return request<BackendSkillSummary[]>(path);
  },

  librarySkills(): Promise<LibrarySkill[]> {
    return request<LibrarySkill[]>("/library/skills");
  },

  listDocuments(): Promise<BackendDocumentSummary[]> {
    return request<{ documents: { doc: CanvasDocument; skillTitle: string; statusCounts: Record<string, number> }[] }>("/documents").then((body) =>
      body.documents.map((row) => ({
        id: row.doc.id,
        title: row.doc.title || row.skillTitle,
        meta: row.skillTitle,
        status: documentStatus(row.statusCounts),
        skill_id: row.doc.skillId,
        skill_version: row.doc.skillRev,
        owner: row.doc.owner,
      })),
    );
  },

  getDocument(id: string): Promise<BackendDocumentDetail> {
    return request<CanvasDetail>(`/documents/${encodeURIComponent(id)}`).then(toDocumentDetail);
  },

  recordDocumentDownload(id: string): Promise<{ id: string; version: number }> {
    return send(`/documents/${encodeURIComponent(id)}/download`, "POST", {});
  },

  // `instructions`: the creation chat's free text for the document agents (at most 4,000 characters).
  async startDocument(skillId: string, title: string, sourceIds: string[] = [], instructions = ""): Promise<BackendDocumentDetail> {
    const created = await send<{ doc: CanvasDocument }>("/documents", "POST", {
      skillId,
      title,
      sourceIds,
      modelId: "gemini-3.1-flash-lite",
      // Supplied is decided on the original value; the server trims and refuses what the contract does not allow.
      ...(instructions.length > 0 ? { instructions } : {}),
    });
    return {
      id: created.doc.id,
      title: created.doc.title || title,
      kicker: "DocGen",
      type: "Document",
      skill_id: created.doc.skillId,
      skill_version: created.doc.skillRev,
      status: "draft",
      version: 1,
      access: "Project team",
      owner: created.doc.owner ?? "",
      updated_label: "Created",
      read_only: false,
      bootstrapped: false,
      output: "",
      model: created.doc.modelId,
    };
  },

  async generateDocument(id: string, _model = ""): Promise<BackendDocumentDetail> {
    const current = await request<CanvasDetail>(`/documents/${encodeURIComponent(id)}`);
    const res = await fetch(`${API}/documents/${encodeURIComponent(id)}/generate`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...authHeaders() },
      body: JSON.stringify({
        sectionIds: current.skill.sections.map((section) => section.id),
        ...(current.units.some((unit) => unit.contentMd) ? { regenerate: true } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const error = errorFromBody(body, res.status);
      throw new BackendError(error.message, res.status, error.code, error.field, error.existingName, error.missingFields);
    }
    await res.text();
    return request<CanvasDetail>(`/documents/${encodeURIComponent(id)}`).then(toDocumentDetail);
  },

  submitSkill(id: string): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/submit`, "POST", {});
  },

  notifications(): Promise<NotificationList> {
    return request<NotificationList>("/notifications");
  },

  markNotificationRead(id: string): Promise<AppNotification> {
    return send<AppNotification>(`/notifications/${encodeURIComponent(id)}/read`, "POST", {});
  },

  markAllNotificationsRead(): Promise<NotificationList> {
    return send<NotificationList>("/notifications/read-all", "POST", {});
  },

  startSkillVersion(id: string): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/version`, "POST", {});
  },

  decideSkill(id: string, decision: "publish" | "reject" | "archive"): Promise<SkillDetail> {
    return send<SkillDetail>(`/skills/${encodeURIComponent(id)}/decision`, "POST", { decision });
  },

  createUser(payload: {
    email: string;
    name: string;
    persona: string;
  }): Promise<BackendUserSummary> {
    return send<BackendUserSummary>("/users", "POST", payload);
  },

  setUserRole(email: string, persona: string): Promise<BackendUserSummary> {
    return send<BackendUserSummary>(`/users/${encodeURIComponent(email)}`, "PATCH", { persona });
  },

  setUserStatus(email: string, status: "active" | "inactive"): Promise<BackendUserSummary> {
    return send<BackendUserSummary>(`/users/${encodeURIComponent(email)}`, "PATCH", { status });
  },

  assistantChat(
    message: string,
    pageContext: string,
    history: { role: string; text: string }[] = [],
    signal?: AbortSignal,
  ): Promise<{ reply: string }> {
    return send<{ reply: string }>(
      "/assistant/chat",
      "POST",
      { message, page_context: pageContext, history },
      signal,
    );
  },
};

// The same request pipeline for other clients (src/lib/client/knowledge.ts): the /api prefix, the CSRF header on
// unsafe methods, the activity bar, the 401 event, the error envelope.
export const apiRequest = request;
export const apiSend = send;
