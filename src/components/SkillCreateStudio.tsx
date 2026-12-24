"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { ReviewerPicker } from "@/components/ReviewerPicker";
import { toast } from "@/lib/client/toast";
import { PublicationRequest } from "@/components/PublicationRequest";
import { HoverHint } from "@/components/HoverHint";
import { PagedBlock, SkillDocumentReview } from "@/components/SkillDocumentReview";
import { SkillConfirmDialog } from "@/components/SkillConfirmDialog";
import { SkillFeedbackLoop } from "@/components/SkillFeedbackLoop";
import { SubSkillPackageCard } from "@/components/SubSkillPackageCard";
import { SkillTypeToggle } from "@/components/SkillTypeToggle";
import { SectionSubSkillMenu } from "@/components/SectionSubSkillMenu";
import { sectionForHeading, sectionHeading, showsSectionMenus, skillTypeEditable } from "@/lib/subSkills";
import { SkillFileCard } from "@/components/SkillFiles";
import { SkillIterationCompare } from "@/components/SkillIterationCompare";
import { SkillJourney } from "@/components/SkillJourney";
import { SkillModelMenu, type SkillModelOption } from "@/components/SkillModelMenu";
import { SkillOptimizePanel } from "@/components/SkillOptimizePanel";
import { findTester } from "@/lib/skillRole";
import { KIND_OPTIONS, SME_UPLOAD_OPTIONS, formatVerdict, guessFileKind, hasFeedbackView, isTesterInput, kindLabel, parseVerdict, publicationBlocker, stageOfKind, supportingFiles, testInputFiles, testResultFiles, versionLabel, viewLabel, viewsFor, type DetailView, type FileKind, type SkillFile, type VerdictOutcome } from "@/lib/skillOptimize";
import { uploadSkillFileWithProgress } from "@/lib/client/skillFileUpload";
import { documentPanelActions } from "@/components/skillDocumentActions";
import { SkillTestOutcome, VerdictBadge } from "@/components/SkillTestOutcome";
import { SkillRunCard, SkillRunResultCard } from "@/components/SkillRunCard";
import { isOpen } from "@/lib/intake";
import { answerableReplies } from "@/lib/cardAnswers";
import { mayReadConversation } from "@/lib/conversationAccess";
import { SkillTurnCards } from "@/components/SkillTurnCards";
import type { CardAnswer } from "@/components/turnCards";
import { SkillIntakeChecklist } from "@/components/SkillIntakeChecklist";
import { ConversationDownload } from "@/components/ConversationDownload";
import type { IntakeState } from "@/shared/api/skills";

function SkillReplyMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" aria-hidden="true">
      <rect width="24" height="24" rx="7" fill="#ececf1" />
      <path
        fill="none"
        stroke="#3f3f46"
        strokeWidth="1.6"
        strokeLinecap="round"
        d="M12 6.4v11.2M6.4 12h11.2M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6"
      />
    </svg>
  );
}
import { FALLBACK_CHAT_MODELS } from "@/lib/chat-models";
import { AppAlert } from "@/components/AppAlert";
import { BackendError, backend, type CommentAnchor, type SkillChatMessage, type SkillDetail, type SkillRunResult, type SkillRunSummary, type SkillSessionRunPayload, type SkillTestRunOptions } from "@/lib/client/backend";
import { noticeFromError, type AppNotice } from "@/lib/client/errors";
import { ATTACH_EXTENSIONS, DOCUMENT_EXTENSIONS, TEST_RESULT_EXTENSIONS, acceptFor, screenSkillUploads, uploadResolvingNameClash } from "@/lib/skillUploads";
import { UploadWarnings } from "@/components/UploadWarnings";
import { useNameClash } from "@/components/NameClashDialog";
import { ChatFilesPanel } from "@/components/ChatFilesPanel";
const testUploadExtensions = (kind: FileKind) => (kind === "test-result" ? TEST_RESULT_EXTENSIONS : DOCUMENT_EXTENSIONS);
const OPENER =
  "Hi! Tell me what document this skill should produce, or what to change, and I'll write it. To build it from examples instead, attach the source documents (inputs) and a finished example of the document (the output), say which is which, and ask me to build the skill. A template is optional.";
const SUB_SKILL_OPENER =
  "Hi! This sub skill writes one section of an orchestration skill. Tell me what the section should contain, or what to change, and I'll update it. It needs no input or output files.";
const openerFor = (skillType: string) => (skillType === "sub" ? SUB_SKILL_OPENER : OPENER);
const COMPOSER_HINT = "Message…";
// One create request at a time: a repeated effect (React dev mode, a quick retry)
// joins the request already in flight instead of minting another draft skill.
let pendingSession: ReturnType<typeof backend.createSkillSession> | null = null;

function createSessionOnce(): ReturnType<typeof backend.createSkillSession> {
  if (!pendingSession) {
    pendingSession = backend.createSkillSession().finally(() => {
      pendingSession = null;
    });
  }
  return pendingSession;
}
// "rejected" is how older records stored a rejection: a Draft back with its creator.
const ASSIGN_STATUSES = new Set(["draft", "rejected", "mvp-review", "mvp-complete"]);
const DRAFT_STATUSES = new Set(["draft", "rejected"]);

function filesAdded(count: number): string {
  return count === 1 ? "File added" : `${count} files added`;
}

// A file attached in the chat while it uploads: the kind it will be stored as, and the share of it sent.
interface ChatUpload {
  key: number;
  file: File;
  kind: FileKind;
  progress: number;
}
// Once submitted or decided, the action bar shows where the skill stands instead of a disabled button.
const DECISION_BADGES: Record<string, { label: string; className: string }> = {
  "needs-review": { label: "Admin Review", className: "border-[#efdfb8] bg-[#fbf5e7] text-[#8a5d12]" },
  published: { label: "Approved", className: "border-[#bbf7d0] bg-[#ecfdf3] text-[#027a48]" },
  archived: { label: "Archived", className: "border-[#e5e7eb] bg-[#f3f4f6] text-[#4b5563]" },
};

function sameOwner(owner: string | undefined, email: string | undefined): boolean {
  if (!owner || !email) return false;
  return owner.trim().toLowerCase() === email.trim().toLowerCase();
}

// `turn` keeps a Builder reply's proposals and held changes, for the cards under it; `latest` marks a reply whose open
// entries may still be answered (lib/cardAnswers.ts answerableReplies).
type ChatLine = { role: "user" | "assistant"; text: string; model?: string; live?: boolean; run?: SkillRunSummary; offersRun?: boolean; turn?: Pick<SkillChatMessage, "suggestions" | "pending_confirmations">; latest?: boolean };

// A Builder reply that offers running the skill (skill-sessions/chat.ts runOffer): its open "run" suggestion.
const offersRun = (item: { suggestions?: { action?: string; status?: string }[] }): boolean =>
  (item.suggestions ?? []).some((entry) => entry.action === "run" && (entry.status ?? "open") === "open");

// The thread as the chat shows it, from the stored messages.
function chatLines(messages: readonly SkillChatMessage[], model: string | undefined): ChatLine[] {
  const answerable = new Set(answerableReplies(messages));
  return messages.map((item) => ({
    role: item.role === "assistant" ? ("assistant" as const) : ("user" as const),
    text: item.text,
    model: item.role === "assistant" ? model : undefined,
    run: item.kind === "run" ? item.run : undefined,
    offersRun: offersRun(item),
    turn: item.role === "assistant" && item.kind !== "run" ? { suggestions: item.suggestions, pending_confirmations: item.pending_confirmations } : undefined,
    latest: answerable.has(item),
  }));
}

export function SkillCreateStudio({
  skillId,
  sessionId,
  startSession = false,
}: {
  skillId?: string;
  sessionId?: string;
  startSession?: boolean;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const [testKind, setTestKind] = useState<FileKind>("test-input");
  const [removingTestFile, setRemovingTestFile] = useState<SkillFile | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLTextAreaElement>(null);
  const creatingRef = useRef<Promise<SkillDetail> | null>(null);
  const sessionKeyRef = useRef(sessionId ?? "");
  const [loadState, setLoadState] = useState<"ready" | "loading" | "not-found" | "failed">(
    skillId || sessionId || startSession ? "loading" : "ready"
  );
  // Opening another skill or session in the same view starts a fresh load.
  const loadKey = `${startSession ? "new" : ""}|${sessionId ?? ""}|${skillId ?? ""}`;
  const [loadedKey, setLoadedKey] = useState(loadKey);
  if (loadKey !== loadedKey) {
    setLoadedKey(loadKey);
    if (skillId || sessionId || startSession) setLoadState("loading");
  }
  const [skill, setSkill] = useState<SkillDetail | null>(null);
  const [models, setModels] = useState<SkillModelOption[]>(FALLBACK_CHAT_MODELS);
  const [model, setModel] = useState("gemini-3.8-flash");
  const [liveModels, setLiveModels] = useState<Set<string>>(() => readLiveModels());
  const [menuOpen, setMenuOpen] = useState(false);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState("");
  const [name, setName] = useState("");
  const [department, setDepartment] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [guardrails, setGuardrails] = useState("");
  const [criteria, setCriteria] = useState("");
  const [restrictSources, setRestrictSources] = useState(false);
  const [fileNotice, setFileNotice] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  // The two documents the compare view opens on; none means its own default, the first and the latest.
  const [comparePair, setComparePair] = useState<{ left: string; right: string } | null>(null);
  const [skillType, setSkillType] = useState("orchestration");
  const [uploads, setUploads] = useState<ChatUpload[]>([]);
  const uploadsRef = useRef<ChatUpload[]>([]);
  const uploadKey = useRef(0);
  const [pageNotice, setPageNotice] = useState<AppNotice | null>(null);
  const [threadNotice, setThreadNotice] = useState<AppNotice | null>(null);
  const [actionNotice, setActionNotice] = useState<AppNotice | null>(null);
  // Files held back or refused: the chat's attach, and the document card's Add Document (Optimize or the SME page).
  const [attachWarnings, setAttachWarnings] = useState<string[]>([]);
  const [uploadWarnings, setUploadWarnings] = useState<string[]>([]);
  const [lastUserText, setLastUserText] = useState("");
  const [lastCardAnswer, setLastCardAnswer] = useState<CardAnswer | null>(null);
  // The intake checklist under the composer, collapsed until opened; `gateOpen` highlights the items that hold SME
  // review once Send for MVP Test was pressed while any is open (lib/intake.ts for_submit).
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmVersion, setConfirmVersion] = useState(false);
  const [sending, setSending] = useState(false);
  // Running the skill from the chat: the run card is open, a run is in flight, and each run's full result by iteration.
  const [runOpen, setRunOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [runResults, setRunResults] = useState<Record<string, SkillRunResult>>({});
  const [detailView, setDetailView] = useState<DetailView>("skill");
  const [reviewOpen, setReviewOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [freshDocId, setFreshDocId] = useState("");
  const clearFreshDoc = useCallback(() => setFreshDocId(""), []);
  const { ask: askNameClash, dialog: nameClashDialog } = useNameClash();

  useEffect(() => {
    if (!startSession || skillId || sessionId) return;
    let alive = true;
    createSessionOnce()
      .then((row) => {
        if (!alive) return;
        sessionKeyRef.current = row.session_id;
        router.replace(`/skills/sessions/${row.session_id}`);
      })
      .catch((err) => {
        if (!alive) return;
        setLoadState("failed");
        setPageNotice(noticeFromError(err, "page"));
      });
    return () => {
      alive = false;
    };
  }, [startSession, skillId, sessionId, router]);

  useEffect(() => {
    if (!sessionId && !skillId) return;
    let alive = true;
    const request = sessionId
      ? Promise.all([
          backend.getSkillSession(sessionId),
          backend.listSkillSessionMessages(sessionId),
        ]).then(([row, thread]) => {
          sessionKeyRef.current = row.session_id;
          return { skill: row.skill, messages: thread.messages };
        })
      : backend.getSkill(skillId as string).then((row) => {
          if (row.session_id) sessionKeyRef.current = row.session_id;
          return { skill: row, messages: row.messages ?? [] };
        });
    request
      .then(({ skill: row, messages }) => {
        if (!alive) return;
        if (row.session_id) sessionKeyRef.current = row.session_id;
        setSkill(row);
        setName(row.name);
        setDepartment(row.department ?? "");
        setDescription(row.description);
        setInstructions(row.instructions ?? "");
        setGuardrails(row.guardrails ?? "");
        setCriteria(row.criteria ?? "");
        setRestrictSources(Boolean(row.restrict_sources));
        setSkillType(row.skill_type ?? "orchestration");
        if (row.model) setModel(row.model);
        if (row.model && messages.some((item) => item.role === "assistant")) {
          setLiveModels((current) => rememberLive(current, row.model as string, true));
        }
        if (messages.length) setChat(chatLines(messages, row.model));
        setLoadState("ready");
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof BackendError && (err.status === 404 || err.status === 403)) {
          setLoadState("not-found");
          return;
        }
        setLoadState("failed");
        setPageNotice(noticeFromError(err, "page"));
      });
    return () => {
      alive = false;
    };
  }, [sessionId, skillId]);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    fetch("/api/models", { signal: controller.signal })
      .then(async (res) => {
        const data = (await res.json()) as { models?: SkillModelOption[]; live?: boolean; error?: string };
        if (!res.ok) throw new Error(data.error || "Could not load models.");
        return data;
      })
      .then((data) => {
        const rows = data.models ?? [];
        if (!alive || rows.length === 0) return;
        setModels(rows);
        setModel((current) => {
          if (current && rows.some((item) => item.id === current)) return current;
          return rows.find((item) => item.id === "gemini-3.8-flash")?.id ?? rows[0].id;
        });
      })
      .catch(() => {
        // The menu already has the project model list. A slow refresh must not block it.
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      alive = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight });
  }, [chat, sending]);

  // Auto-grow the chat textarea; scrollable once it hits max height
  useEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(el.scrollHeight, 160);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 160 ? "auto" : "hidden";
  }, [draft]);

  useEffect(() => {
    if (!actionNotice && !reviewOpen) return;
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || busy) return;
      if (reviewOpen) setReviewOpen(false);
      else setActionNotice(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actionNotice, reviewOpen, busy]);

  const panelActions = documentPanelActions({
    isOwner: Boolean(skill && user && sameOwner(skill.owner, user.email)),
    iterationCount: skill?.iterations?.length ?? 0,
  });
  // Auto-switch to Feedback while in SME review, or when it came back for revisions, once per skill and status.
  const feedbackKey = skill ? `${skill.id}|${skill.status}|${skill.returned_by ?? ""}` : "";
  const [feedbackSeen, setFeedbackSeen] = useState("");
  if (feedbackKey !== feedbackSeen) {
    setFeedbackSeen(feedbackKey);
    if (skill && (skill.status === "mvp-review" || skill.status === "mvp-complete" || (skill.status === "draft" && skill.returned_by))) {
      setDetailView("feedback");
    }
  }

  // The chat's attachments on their way up, with the kind each will be stored as. The ref is read when a file is
  // sent and when it lands, so a kind changed while it uploads is the one kept.
  function changeUploads(change: (current: ChatUpload[]) => ChatUpload[]) {
    uploadsRef.current = change(uploadsRef.current);
    setUploads(uploadsRef.current);
  }

  const ownsSkill = !user || !skill || sameOwner(skill.owner, user.email);

  function addFiles(list: FileList | null) {
    if (!list?.length) return;
    if (blockApprovedEdit("thread")) return;
    const { accepted: picked, warnings } = screenSkillUploads(Array.from(list), ATTACH_EXTENSIONS);
    setAttachWarnings(warnings);
    if (!picked.length) return;
    const added = picked.map((file) => ({
      key: (uploadKey.current += 1),
      file,
      kind: ownsSkill ? guessFileKind(file.name) : ("test-result" as FileKind),
      progress: 0,
    }));
    changeUploads((current) => [...current, ...added]);
    if (skill) void attach(skill.id, added, skill);
  }

  function fail(area: "page" | "thread" | "actions", err: unknown) {
    const notice = noticeFromError(err, area);
    if (notice.area === "page") setPageNotice(notice);
    else if (notice.area === "thread") setThreadNotice(notice);
    else setActionNotice(notice);
  }

  function blockApprovedEdit(area: "page" | "thread" | "actions", ownersOnly = true): boolean {
    if (skill?.status !== "published") return false;
    if (ownersOnly && user && !sameOwner(skill.owner, user.email)) return false;
    fail(area, new BackendError("This skill is approved. Press Start new version before changing it.", 409, "needs_new_version"));
    return true;
  }

  // Uploads the chat's attachments one at a time, each with its progress, and returns the skill after them. A file
  // refused or cancelled leaves the composer with a notice, and the others still go.
  async function attach(id: string, items: ChatUpload[], start: SkillDetail | null): Promise<SkillDetail | null> {
    setBusy(true);
    setThreadNotice(null);
    let current = start;
    let added = 0;
    const isTester = Boolean(skill && user && !sameOwner(skill.owner, user.email) && skill.testers?.some((item) => item.email === user.email));
    for (const item of items) {
      const kindNow = () => uploadsRef.current.find((row) => row.key === item.key)?.kind ?? item.kind;
      const sentKind = kindNow();
      try {
        const sent = await uploadResolvingNameClash(
          (onConflict) =>
            uploadSkillFileWithProgress(id, item.file, {
              kind: sentKind,
              stage: sentKind === "test-result" ? "testing" : stageOfKind(sentKind),
              onConflict,
              onProgress: (fraction) => changeUploads((rows) => rows.map((row) => (row.key === item.key ? { ...row, progress: fraction } : row))),
            }),
          item.file.name,
          askNameClash,
        );
        if (sent) {
          const known = new Set((current?.files ?? []).map((file) => file.id));
          const landed = (sent.files ?? []).find((file) => !known.has(file.id));
          const wanted = kindNow();
          current = landed && wanted !== sentKind ? await backend.updateSkillFileKind(id, landed.id, wanted) : sent;
          added += 1;
        }
      } catch (err) {
        fail(isTester ? "actions" : "thread", err);
      } finally {
        changeUploads((rows) => rows.filter((row) => row.key !== item.key));
      }
    }
    if (current && current !== skill) setSkill(current);
    if (added) toast.success(filesAdded(added));
    setBusy(false);
    return current;
  }

  async function ensureSkill(): Promise<SkillDetail> {
    if (skill) return skill;
    if (creatingRef.current) return creatingRef.current;
    const pending = createSkillRecord();
    creatingRef.current = pending;
    try {
      return await pending;
    } finally {
      creatingRef.current = null;
    }
  }

  async function createSkillRecord(): Promise<SkillDetail> {
    const row = await backend.createSkillSession();
    sessionKeyRef.current = row.session_id;
    let current = row.skill;
    const title = name.trim();
    if (title && title !== current.name) {
      current = await backend.updateSkill(current.id, {
        name: title,
        description: description.trim(),
        department: department.trim(),
        instructions: instructions.trim() || draft.trim(),
        skill_type: skillType,
        model,
      });
    }
    if (uploadsRef.current.length) current = (await attach(current.id, uploadsRef.current, current)) ?? current;
    setSkill(current);
    setName(current.name);
    return current;
  }

  // A model that is not offered falls back to Flash (or the first offered model).
  if (models.length && !models.some((item) => item.id === model)) {
    setModel(models.find((item) => item.id === "gemini-3.8-flash")?.id ?? models[0].id);
  }

  function showSkill(row: SkillDetail) {
    if (row.session_id) sessionKeyRef.current = row.session_id;
    setSkill(row);
    setDuplicateWarning(
      row.duplicate_of
        ? `A skill named ${row.name_conflict || row.duplicate_of} already exists.`
        : null
    );
    setName(row.name);
    setDepartment(row.department ?? "");
    setDescription(row.description);
        setInstructions(row.instructions ?? "");
        setGuardrails(row.guardrails ?? "");
        setCriteria(row.criteria ?? "");
        setRestrictSources(Boolean(row.restrict_sources));
        setSkillType(row.skill_type ?? "orchestration");
        if (row.messages?.length) setChat(chatLines(row.messages, row.model));
  }

  async function sendChat(options?: { retry?: boolean }) {
    if (blockApprovedEdit("thread", false)) return;
    const text = options?.retry ? lastUserText : draft.trim();
    if (!text || !model) return;
    if (!options?.retry) {
      setChat((current) => [...current, { role: "user", text }]);
      setDraft("");
      setLastUserText(text);
      setLastCardAnswer(null);
    }
    setBusy(true);
    setSending(true);
    setThreadNotice(null);
    try {
      const saved = await ensureSkill();
      const sessionKey = sessionKeyRef.current || saved.session_id;
      if (!sessionKey) throw new Error("The skill session was not created.");
      sessionKeyRef.current = sessionKey;
      const data = await backend.postSkillSessionMessage(sessionKey, {
        text,
        model,
        retry: Boolean(options?.retry),
      });
      if (!data.skill) throw new Error("The assistant did not respond.");
      setLiveModels((current) => rememberLive(current, data.model || model, Boolean(data.live)));
      showSkill(data.skill);
      setLastUserText("");
      router.replace(`/skills/sessions/${data.session_id || sessionKey}`);
    } catch (err) {
      setLiveModels((current) => rememberLive(current, model, false));
      fail("thread", err);
    } finally {
      setBusy(false);
      setSending(false);
    }
  }

  // A card's answer (components/SkillTurnCards.tsx): the latest reply's ids accepted or declined, sent with no text.
  // The server writes the colleague's line ("Accepted: ...") and the Builder's next reply. A retry sends the same ids
  // again, so an answer already saved before the assistant failed is not refused as no longer open.
  async function answerCards(answer: CardAnswer, retry = false) {
    const sessionKey = sessionKeyRef.current || skill?.session_id || "";
    if (!sessionKey || !model || blockApprovedEdit("thread", false)) return;
    setLastCardAnswer(answer);
    setLastUserText("");
    setBusy(true);
    setSending(true);
    setThreadNotice(null);
    try {
      const data = await backend.postSkillSessionMessage(sessionKey, { text: "", model, retry, accept: answer.accept ?? [], decline: answer.decline ?? [] });
      setLiveModels((current) => rememberLive(current, data.model || model, Boolean(data.live)));
      showSkill(data.skill);
      setLastCardAnswer(null);
    } catch (err) {
      fail("thread", err);
    } finally {
      setBusy(false);
      setSending(false);
    }
  }

  function recipePayload() {
    return {
      instructions: instructions.trim(),
      guardrails: guardrails.trim(),
      criteria: criteria.trim(),
      restrict_sources: restrictSources,
    };
  }

  async function persistRecipe(id: string) {
    return backend.updateSkill(id, recipePayload());
  }

  function recipeChanged(current: SkillDetail): boolean {
    const next = recipePayload();
    return (
      next.instructions !== (current.instructions ?? "").trim() ||
      next.guardrails !== (current.guardrails ?? "").trim() ||
      next.criteria !== (current.criteria ?? "").trim() ||
      next.restrict_sources !== Boolean(current.restrict_sources)
    );
  }

  function changeView(view: DetailView) {
    if (skill && detailView !== view && (detailView === "optimize" || view === "optimize") && recipeChanged(skill)) {
      if (blockApprovedEdit("actions")) {
        setDetailView(view);
        return;
      }
      // Merge only the recipe: a generation that finishes meanwhile must not be overwritten by this reply.
      void persistRecipe(skill.id)
        .then((row) =>
          setSkill((current) =>
            current && current.id === row.id
              ? {
                  ...current,
                  instructions: row.instructions,
                  guardrails: row.guardrails,
                  criteria: row.criteria,
                  restrict_sources: row.restrict_sources,
                }
              : current
          )
        )
        .catch((err) => fail("actions", err));
    }
    setDetailView(view);
  }

  async function uploadOptimize(list: FileList | null, kind: FileKind) {
    if (!list?.length || blockApprovedEdit("actions")) return;
    const { accepted, warnings } = screenSkillUploads(Array.from(list), DOCUMENT_EXTENSIONS);
    setUploadWarnings(warnings);
    if (!accepted.length) return;
    setBusy(true);
    setActionNotice(null);
    let next: SkillDetail | null = null;
    let added = 0;
    try {
      let working: SkillDetail = skill ?? (await ensureSkill());
      const stage = KIND_OPTIONS.find((item) => item.id === kind)?.stage ?? "creation";
      next = working;
      for (const file of accepted) {
        const id = working.id;
        const sent: SkillDetail | null = await uploadResolvingNameClash(
          (onConflict) => backend.uploadSkillFile(id, file, { kind, stage, onConflict, kindChosen: true }),
          file.name,
          askNameClash,
        );
        if (sent) {
          working = sent;
          next = sent;
          added += 1;
        }
      }
      if (added) {
        setFileNotice("Document saved. Generate again to use the updated set.");
        toast.success(filesAdded(added));
      }
    } catch (err) {
      fail("actions", err);
    } finally {
      if (next && next !== skill) showSkill(next);
      setBusy(false);
    }
  }

  async function removeSupporting(file: SkillFile) {
    if (!skill || blockApprovedEdit("actions")) return;
    setBusy(true);
    setActionNotice(null);
    try {
      showSkill(await backend.removeSkillFile(skill.id, file.id));
      setFileNotice("Document removed. The next generated document uses the remaining files.");
      toast.success(`Removed ${file.name}`);
    } catch (err) {
      fail("actions", err);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  function closeReview() {
    if (busy) return;
    setReviewOpen(false);
  }

  async function renameSkill() {
    const title = name.trim();
    if (!skill || !title || title === skill.name || blockApprovedEdit("actions")) return;
    setActionNotice(null);
    setDuplicateWarning(null);
    try {
      setSkill(await backend.updateSkill(skill.id, { name: title }));
      toast.success("Name saved");
    } catch (err) {
      if (err instanceof BackendError && err.code === "duplicate_name") {
        setDuplicateWarning(err.message);
        setName(skill.name);
        return;
      }
      setDuplicateWarning(noticeFromError(err, "actions").message);
    }
  }

  async function startNewVersion() {
    if (!skill || busy) return;
    setConfirmVersion(false);
    setBusy(true);
    setActionNotice(null);
    try {
      const updated = await backend.startSkillVersion(skill.id);
      showSkill(updated);
      toast.success(`${versionLabel(updated.version)} is a Draft`);
    } catch (err) {
      fail("actions", err);
    } finally {
      setBusy(false);
    }
  }

  function reviseFromDocument(documentNumber: number) {
    setDraft(`After reviewing Document ${documentNumber}, change the skill: `);
    window.requestAnimationFrame(() => {
      const el = chatRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  async function runSample(documentModel?: string, options?: SkillTestRunOptions) {
    setBusy(true);
    setActionNotice(null);
    try {
      const current = skill ?? (await ensureSkill());
      const saved = recipeChanged(current) ? await persistRecipe(current.id) : current;
      const row = await backend.runSkillIteration(saved.id, { ...recipePayload(), model: documentModel, ...(options ?? {}) });
      showSkill(row);
      setFreshDocId(row.iterations?.[row.iterations.length - 1]?.id ?? "");
      toast.success(`Document ${row.iterations?.length || 1} is ready`);
    } catch (err) {
      fail("actions", err);
    } finally {
      setBusy(false);
    }
  }

  // Runs the skill from the chat (POST /api/skill-sessions/{id}/run), the unsaved recipe saved first as a test
  // document run saves it. The thread shows the run's line and its result card; the chat stays usable after it.
  async function runInChat(payload: SkillSessionRunPayload) {
    if (!skill) return;
    const sessionKey = sessionKeyRef.current || skill.session_id;
    if (!sessionKey) return;
    setBusy(true);
    setRunning(true);
    try {
      if (recipeChanged(skill)) await persistRecipe(skill.id);
      const data = await backend.runSkillInSession(sessionKey, payload);
      setRunResults((current) => ({ ...current, [data.result.iteration_id]: data.result }));
      showSkill(data.skill);
      setRunOpen(false);
    } catch (err) {
      toast.error(noticeFromError(err, "thread").message);
    } finally {
      setBusy(false);
      setRunning(false);
    }
  }

  function openRunDocument(iterationId: string) {
    setFreshDocId(iterationId);
    changeView(detailView === "feedback" && skill && hasFeedbackView(skill) ? "feedback" : "optimize");
  }

  // Review is held while an intake item it needs is open: the checklist opens with those items highlighted.
  function holdReview() {
    setChecklistOpen(true);
    setGateOpen(true);
    const labels = (skill?.intake?.items ?? []).filter((item) => reviewHeldBy.includes(item.id)).map((item) => item.label);
    toast.error(`Before SME review, settle: ${labels.join(", ")}. They are highlighted in the checklist under the chat.`);
  }

  // A decision recorded from the checklist: the state at once, then the skill (a confirmed proposal sets a field).
  function updateIntake(state: IntakeState) {
    setSkill((current) => (current ? { ...current, intake: state } : current));
    if (gateOpen && !state.open_for_submit.length) {
      setGateOpen(false);
      toast.success("Ready for SME review");
    }
    void reloadSkill().catch((err) => fail("actions", err));
  }

  async function reloadSkill() {
    if (!skill) return;
    showSkill(await backend.getSkill(skill.id));
  }

  function compareDocuments(left: string, right: string) {
    setComparePair({ left, right });
    setCompareOpen(true);
  }

  async function leaveComment(iterationId: string, text: string, anchor?: CommentAnchor) {
    if (!skill) return;
    setBusy(true);
    setActionNotice(null);
    try {
      setSkill(await backend.addSkillComment(skill.id, text, iterationId, anchor));
      toast.success("Comment added");
    } catch (err) {
      fail("actions", err);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function replyToComment(commentId: string, text: string, status: "resolved" | "outstanding") {
    if (!skill) return;
    setBusy(true);
    setActionNotice(null);
    try {
      setSkill(await backend.replyToSkillComment(skill.id, commentId, text, status));
      toast.success(status === "resolved" ? "Reply sent · marked resolved" : "Reply sent · marked outstanding");
    } catch (err) {
      fail("actions", err);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function changeFileKind(file: SkillFile, kind: FileKind) {
    if (!skill || kind === file.kind) return;
    if (user && sameOwner(skill.owner, user.email) && blockApprovedEdit("thread")) return;
    setBusy(true);
    setThreadNotice(null);
    try {
      setSkill(await backend.updateSkillFileKind(skill.id, file.id, kind));
      toast.success(`${file.name} is now ${kindLabel(kind).toLowerCase()}`);
    } catch (err) {
      fail("thread", err);
    } finally {
      setBusy(false);
    }
  }

  async function removeFile(fileId: string) {
    if (!skill) return;
    if (user && sameOwner(skill.owner, user.email) && blockApprovedEdit("thread")) return;
    setBusy(true);
    setActionNotice(null);
    setThreadNotice(null);
    try {
      setSkill(await backend.removeSkillFile(skill.id, fileId));
      toast.success("File removed");
    } catch (err) {
      fail(user && !sameOwner(skill.owner, user.email) ? "actions" : "thread", err);
    } finally {
      setBusy(false);
    }
  }

  async function runTesterSample(documentModel?: string, options?: SkillTestRunOptions) {
    if (!skill) return;
    setBusy(true);
    setActionNotice(null);
    try {
      setSkill(await backend.runSkillIteration(skill.id, { ...(documentModel ? { model: documentModel } : {}), ...(options ?? {}) }));
      toast.success("Your test document is ready");
    } catch (err) {
      fail("actions", err);
    } finally {
      setBusy(false);
    }
  }

  async function uploadTestFiles(list: FileList | null, kind: FileKind) {
    if (!skill || !list?.length) return;
    const { accepted, warnings } = screenSkillUploads(Array.from(list), testUploadExtensions(kind));
    setUploadWarnings(warnings);
    if (!accepted.length) return;
    setBusy(true);
    setActionNotice(null);
    let current = skill;
    let sent = 0;
    let at = 0;
    try {
      for (const file of accepted) {
        const next = await uploadResolvingNameClash((onConflict) => backend.uploadSkillFile(skill.id, file, { kind, stage: "testing", onConflict }), file.name, askNameClash);
        if (next) {
          current = next;
          sent += 1;
        }
        at += 1;
      }
      if (sent) toast.success(filesAdded(sent));
    } catch (err) {
      setUploadWarnings([...warnings, `${accepted[at].name}: ${noticeFromError(err, "actions").message}`]);
    } finally {
      if (sent) setSkill(current);
      setBusy(false);
    }
  }

  async function submitOutcome(outcome: VerdictOutcome, note: string) {
    if (!skill || !user) return;
    setBusy(true);
    setActionNotice(null);
    try {
      const self = findTester(skill.testers, user.email);
      const verdict = formatVerdict(outcome, note);
      setSkill(
        self?.status === "complete"
          ? await backend.submitSkillVerdict(skill.id, verdict)
          : await backend.completeSkillTest(skill.id, verdict),
      );
      toast.success(outcome === "passed" ? "Outcome sent: Passed. Thank you for testing." : "Outcome sent: Needs revisions. Thank you for testing.");
    } catch (err) {
      fail("actions", err);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  const saved = skill?.files ?? [];
  const mine = findTester(skill?.testers, user?.email);
  const tester = Boolean(skill && user && !sameOwner(skill.owner, user.email) && mine);
  const testingComplete = mine?.status === "complete";
  const supporting = supportingFiles(saved);
  const results = testResultFiles(saved);
  const myTestFiles = testInputFiles(saved, user?.email);
  // Run it, beside the composer: the owner's, once the session exists; held while the intake says no input document
  // is attached, with the intake's own question as the reason.
  const runSession = skill?.session_id || sessionId || "";
  const showRun = Boolean(skill && user && sameOwner(skill.owner, user.email) && runSession);
  const testInputs = skill?.intake?.items.find((item) => item.id === "test_inputs");
  const runBlocked = testInputs && isOpen(testInputs) ? testInputs.question : "";
  // The conversation log: the owner's, or a reviewing Business Administrator's while the skill is in Admin Review
  // (never a tester's), by the rule the route applies.
  const canDownloadConversation = Boolean(runSession && skill && user && mayReadConversation(skill, user));
  // Review starts only once the intake items it needs are settled (server/skills/readiness.ts requireReadyForReview).
  const reviewHeldBy = skill && user && sameOwner(skill.owner, user.email) && DRAFT_STATUSES.has(skill.status) ? (skill.intake?.open_for_submit ?? []) : [];
  const thread: ChatLine[] = [{ role: "assistant", text: openerFor(skillType) }, ...chat];
  // An SME's test ends with their outcome: the page closes and they go home.
  const testFinished = tester && testingComplete && Boolean(mine?.verdict?.trim());

  useEffect(() => {
    if (testFinished) router.replace("/");
  }, [testFinished, router]);

  if (testFinished) return null;

  if (loadState === "loading") return <StudioSkeleton />;

  if (loadState === "not-found") {
    return (
      <div className="flex h-full min-h-0 items-center justify-center bg-[#f6f7f9] px-6">
        <div className="max-w-[420px] text-center">
          <h1 className="title-mark text-[22px] font-bold tracking-[-0.03em]">Session not found</h1>
          <p className="mt-2 text-[14px] leading-[1.55] text-muted">
            This skill session does not exist, or you do not have access to it.
          </p>
          <Link href="/skills" className="btn btn-primary mt-5 inline-flex">
            Back to Skill Studio
          </Link>
        </div>
      </div>
    );
  }

  if (loadState === "failed") {
    return (
      <div className="flex h-full min-h-0 items-center justify-center bg-[#f6f7f9] px-6">
        <div className="w-full max-w-[420px]">
          <h1 className="title-mark text-[22px] font-bold tracking-[-0.03em]">Could not open this session</h1>
          <p className="mt-2 mb-4 text-[14px] leading-[1.55] text-muted">
            The session is still here. This is a load failure, not a missing skill.
          </p>
          {pageNotice && (
            <AppAlert
              notice={pageNotice}
              onRetry={pageNotice.retryable ? () => window.location.reload() : undefined}
              onDismiss={() => setPageNotice(null)}
            />
          )}
          <Link href="/skills" className="btn btn-secondary mt-5 inline-flex">
            Back to Skill Studio
          </Link>
        </div>
      </div>
    );
  }

  if (tester && skill && user) {
    return (
      <div className="h-full min-h-0 overflow-y-auto bg-[#f6f7f9]">
        {nameClashDialog}
        <div className="mx-auto flex w-full max-w-[920px] flex-col gap-4 px-6 py-6">
          <header className="surface-card px-5 py-5">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="eyebrow mb-1.5">SME test</p>
                <h1 className="text-[26px] font-bold tracking-[-0.03em]">{skill.name}</h1>
                <p className="mt-2 max-w-[640px] text-[14px] leading-6 text-muted">
                  {skill.description || "No business description."}
                </p>
              </div>
              <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium ${testingComplete ? "bg-[#ecfdf3] text-[#027a48]" : "bg-[#f4f4f5] text-[#3f3f46]"}`}>
                {testingComplete ? "Complete" : "In progress"}
              </span>
            </div>
            {skill.instructions && (
              <p className="mt-4 border-l-2 border-[#111] pl-3 text-[13px] leading-6 text-[#3f3f46]">
                {skill.instructions}
              </p>
            )}
          </header>

          <SkillFileCard
            title="Upload documents"
            description="Your test runs use only the documents you add here, never the creator's. Add an input, an output template, or an output or validation example. Add a test result to share your findings."
            empty="Add an input, an output template, an output or validation example, or a test result."
            files={[...myTestFiles, ...results]}
            skillId={skill.id}
            busy={busy}
            onRemove={setRemovingTestFile}
            canRemove={(file) => (file.uploaded_by ?? "").toLowerCase() === user.email.toLowerCase()}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="sme-file-kind">Document kind</label>
                <select
                  id="sme-file-kind"
                  value={testKind}
                  disabled={busy}
                  onChange={(event) => setTestKind(event.target.value as FileKind)}
                  className="rounded-lg border border-hairline bg-white px-2.5 py-1.5 text-[12px] text-[#111]"
                >
                  {SME_UPLOAD_OPTIONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
                  Add Document
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  accept={acceptFor(testUploadExtensions(testKind))}
                  className="sr-only"
                  onChange={(event) => { void uploadTestFiles(event.target.files, testKind); event.target.value = ""; }}
                />
              </div>
            }
            alert={uploadWarnings.length > 0 && <UploadWarnings warnings={uploadWarnings} onDismiss={() => setUploadWarnings([])} />}
          />
          {removingTestFile && (
            <SkillConfirmDialog
              title={`Remove ${removingTestFile.name}?`}
              body={
                isTesterInput(removingTestFile.kind)
                  ? "The file leaves your test documents. Your next test document uses the remaining set."
                  : "The file leaves your testing results."
              }
              confirmLabel="Remove"
              busy={busy}
              onCancel={() => setRemovingTestFile(null)}
              onConfirm={() => {
                const file = removingTestFile;
                void removeFile(file.id).then(() => setRemovingTestFile(null));
              }}
            />
          )}

          <SubSkillPackageCard entries={skill.sub_skill_package ?? []} tester />

          <section className="surface-card overflow-hidden">
            <SkillDocumentReview
              skill={skill}
              role="tester"
              busy={busy}
              layout="page"
              onGenerate={runTesterSample}
              onComment={leaveComment}
            />
          </section>

          <SkillTestOutcome
            owner={skill.owner}
            editable={skill.status === "mvp-review" || skill.status === "mvp-complete"}
            busy={busy}
            onSubmit={submitOutcome}
          />

          {actionNotice && (
            <AppAlert notice={actionNotice} onDismiss={() => setActionNotice(null)} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-1 bg-white lg:grid-cols-2">
      {nameClashDialog}
      <section className="flex min-h-0 flex-col border-b border-hairline lg:border-b-0 lg:border-r">
        {pageNotice && (
          <div className="border-b border-hairline px-4 py-2">
            <AppAlert notice={pageNotice} onDismiss={() => setPageNotice(null)} />
          </div>
        )}
        <div className="flex h-12 items-center justify-between gap-3 border-b border-hairline bg-white px-4">
          <div className="flex min-w-0 items-baseline gap-2">
            <h1 className="shrink-0 text-[15px] font-semibold tracking-[-0.011em]">Skill Studio</h1>
            {name.trim() && (
              <span className="truncate text-[13px] text-muted">{name.trim()}</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canDownloadConversation && <ConversationDownload sessionId={runSession} disabled={busy} />}
            <SkillModelMenu
              models={models}
              value={model}
              liveIds={liveModels}
              open={menuOpen}
              disabled={busy}
              onOpenChange={setMenuOpen}
              onChange={setModel}
            />
          </div>
        </div>
        <div ref={threadRef} className="relative min-h-0 flex-1 overflow-y-auto bg-white px-4 py-4">
          <div className="mx-auto flex w-full max-w-[640px] flex-col gap-4">
            {thread.map((line, index) => {
              const mine = line.role === "user";
              return (
                <Fragment key={index}>
                <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                  {mine ? (
                    <div className="relative max-w-[85%]">
                      <p className="whitespace-pre-wrap break-words rounded-[18px] rounded-br-none bg-[#efe6ff] px-4 py-2.5 text-[15px] leading-7 tracking-[-0.011em] text-[#1a1a1a]">
                        {line.text}
                      </p>
                      <svg viewBox="0 0 14 16" className="absolute -right-[10px] bottom-0 h-4 w-3.5" aria-hidden>
                        <path fill="#efe6ff" d="M0 0c1.5 2 4.5 6 6 10 .8 2.2 1.2 4.2 1.3 6H0V0Z" />
                      </svg>
                    </div>
                  ) : (
                    <div className="flex max-w-[85%] items-end gap-2">
                      <span className="mb-1 flex h-6 w-6 shrink-0 items-center justify-center" aria-hidden>
                        <SkillReplyMark />
                      </span>
                      <div className="relative min-w-0">
                        <p className="whitespace-pre-wrap break-words rounded-[18px] rounded-bl-none bg-[#f4f4f6] px-4 py-2.5 text-[15px] leading-7 tracking-[-0.011em] text-[#1a1a1a]">
                          {line.text}
                        </p>
                        <svg viewBox="0 0 14 16" className="absolute -left-[10px] bottom-0 h-4 w-3.5 scale-x-[-1]" aria-hidden>
                          <path fill="#f4f4f6" d="M0 0c1.5 2 4.5 6 6 10 .8 2.2 1.2 4.2 1.3 6H0V0Z" />
                        </svg>
                      </div>
                    </div>
                  )}
                </div>
                {line.turn && ownsSkill && (
                  <div className="pl-8">
                    <SkillTurnCards message={line.turn} latest={Boolean(line.latest)} busy={busy} onAnswer={(answer) => void answerCards(answer)} />
                  </div>
                )}
                {line.offersRun && showRun && !(skill?.iterations ?? []).length && (
                  <div className="pl-8">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={busy || runOpen || Boolean(runBlocked)}
                      title={runBlocked || undefined}
                      onClick={() => setRunOpen(true)}
                    >
                      Run the skill
                    </button>
                  </div>
                )}
                {line.run && skill && (
                  <div className="pl-8">
                    <SkillRunResultCard
                      sessionId={runSession}
                      skill={skill}
                      summary={line.run}
                      result={runResults[line.run.iteration_id]}
                      busy={busy}
                      onOpen={openRunDocument}
                      onRegenerate={runInChat}
                    />
                  </div>
                )}
                </Fragment>
              );
            })}
            {runOpen && showRun && (
              <div className="pl-8">
                <SkillRunCard sessionId={runSession} skillId={skill?.id ?? ""} busy={busy} onRun={runInChat} onCancel={() => setRunOpen(false)} onSettled={() => void reloadSkill()} />
              </div>
            )}
            {running && (
              <p className="pl-8 text-[13px] text-muted" role="status">
                Running the skill. A test document can take a few minutes.
              </p>
            )}
            {threadNotice && (
              <AppAlert
                notice={threadNotice}
                onRetry={threadNotice.retryable && (lastUserText || lastCardAnswer) ? () => void (lastCardAnswer ? answerCards(lastCardAnswer, true) : sendChat({ retry: true })) : undefined}
                onDismiss={() => setThreadNotice(null)}
              />
            )}
            {sending && (
              <div className="flex justify-start" aria-label="Skill Studio is typing">
                <div className="flex items-end gap-2">
                  <span className="mb-1 flex h-6 w-6 shrink-0 items-center justify-center" aria-hidden>
                    <SkillReplyMark />
                  </span>
                  <div className="relative">
                  <span className="flex items-center gap-1 rounded-[18px] rounded-bl-none bg-[#f4f4f6] px-4 py-3">
                    <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[#8e8e93]" />
                    <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[#8e8e93]" />
                    <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[#8e8e93]" />
                  </span>
                  <svg viewBox="0 0 14 16" className="absolute -left-[10px] bottom-0 h-4 w-3.5 scale-x-[-1]" aria-hidden>
                    <path fill="#f4f4f6" d="M0 0c1.5 2 4.5 6 6 10 .8 2.2 1.2 4.2 1.3 6H0V0Z" />
                  </svg>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        <form
          className="bg-white px-4 pb-4 pt-1"
          onSubmit={(event) => {
            event.preventDefault();
            void sendChat();
          }}
        >
          <ChatFilesPanel
            skillId={skill?.id ?? ""}
            files={supporting}
            uploads={uploads.map((item) => ({ key: item.key, name: item.file.name, progress: item.progress }))}
            busy={busy}
            onRemove={(fileId) => void removeFile(fileId)}
            roles={ownsSkill ? KIND_OPTIONS : undefined}
            onChangeKind={ownsSkill ? (file, kind) => void changeFileKind(file as SkillFile, kind as FileKind) : undefined}
          />
          {attachWarnings.length > 0 && (
            <div className="mb-2">
              <UploadWarnings warnings={attachWarnings} onDismiss={() => setAttachWarnings([])} />
            </div>
          )}
          <div className="flex items-center gap-1 rounded-[28px] border border-[#e6e6e6] bg-[#f7f7f8] py-1.5 pl-1.5 pr-1.5 focus-within:border-[#d4d4d8] focus-within:bg-white">
            <button
              type="button"
              aria-label="Attach Supporting Document"
              onClick={() => fileRef.current?.click()}
              className="group/attach relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#3f3f46] hover:bg-[#ececee]"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
                <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
              </svg>
              <span className="pointer-events-none absolute bottom-full left-0 z-20 mb-2 whitespace-nowrap rounded-md bg-[#18181b] px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-sm transition group-hover/attach:opacity-100">
                Attach Supporting Document
              </span>
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={acceptFor(ATTACH_EXTENSIONS)}
              className="sr-only"
              onChange={(event) => {
                addFiles(event.target.files);
                event.target.value = "";
              }}
            />
            <textarea
              ref={chatRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void sendChat();
                }
              }}
              placeholder={COMPOSER_HINT}
              rows={1}
              className="min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-[14px] leading-5 outline-none transition-[height] duration-150 no-scrollbar"
            />
            {showRun && (
              <button
                type="button"
                className="btn btn-secondary shrink-0"
                disabled={busy || runOpen || Boolean(runBlocked)}
                title={runBlocked || "Run the skill on its input documents and see what it leaves for you"}
                onClick={() => setRunOpen(true)}
              >
                Run it
              </button>
            )}
            <button
              type="submit"
              aria-label="Send"
              disabled={busy || !draft.trim() || !model}
              className="btn-ai-icon shrink-0"
            >
              <svg viewBox="0 0 24 24" className="h-[14px] w-[14px]" fill="none" aria-hidden>
                <path
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 12 3.27 3.13A59.8 59.8 0 0 1 21.49 12 59.8 59.8 0 0 1 3.27 20.87L6 12Zm0 0h7.5"
                />
              </svg>
            </button>
          </div>
          {ownsSkill && skill?.intake && (
            <div className="mt-2">
              <SkillIntakeChecklist
                skillId={skill.id}
                intake={skill.intake}
                busy={busy}
                compact
                expanded={checklistOpen}
                onToggle={setChecklistOpen}
                highlight={gateOpen ? reviewHeldBy : undefined}
                onState={updateIntake}
              />
            </div>
          )}
        </form>
      </section>

      <section className="flex min-h-0 flex-1 flex-col bg-white">
        <div className="flex h-12 items-center gap-3 border-b border-hairline px-4">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void renameSkill()}
            placeholder="Skill name"
            aria-label="Skill name"
            className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold tracking-[-0.011em] outline-none placeholder:text-[#c4c4c8]"
          />
          {skill && user && sameOwner(skill.owner, user.email) && (
            <SkillTypeToggle skill={skill} editable={skillTypeEditable(skill, true)} busy={busy} onSaved={showSkill} />
          )}
          {skill && (
            <div className="flex shrink-0 rounded-full border border-hairline bg-[#f6f7f9] p-0.5" role="tablist" aria-label="Skill details">
              {[
                ...viewsFor(skill),
                "journey" as const,
              ].map((view) => (
                <button
                  key={view}
                  type="button"
                  role="tab"
                  aria-selected={detailView === view}
                  onClick={() => changeView(view)}
                  className={`rounded-full px-3 py-1 text-[12px] font-medium ${detailView === view ? "bg-white text-[#111] shadow-sm" : "text-muted"}`}
                >
                  {view === "journey" ? "Journey" : viewLabel(view)}
                </button>
              ))}
            </div>
          )}
        </div>
        {duplicateWarning && (
          <p className="border-b border-hairline px-4 py-2 text-[12px] leading-5 text-[#b42318]">
            {duplicateWarning} Choose another name.
          </p>
        )}
        {skill?.package_of_name && (
          <p className="border-b border-hairline bg-[#f5f3ff] px-4 py-2 text-[12px] leading-5 text-[#5b21b6]">
            Part of the package of{" "}
            <Link href={`/skills/${encodeURIComponent(skill.part_of ?? "")}`} className="font-medium underline">
              {skill.package_of_name}
            </Link>
            . It goes through MVP testing and review like any skill, and is published with that skill if it is not yet approved then.
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto bg-[#f6f7f9]">
          {skill && detailView === "journey" ? (
            <SkillJourney skill={skill} />
          ) : detailView === "optimize" ? (
            <SkillOptimizePanel
              skill={skill}
              skillId={skill?.id ?? ""}
              busy={busy}
              notice={fileNotice}
              openId={freshDocId}
              onOpened={clearFreshDoc}
              onGenerate={runSample}
              onRevise={reviseFromDocument}
              onUpload={uploadOptimize}
              onRemove={removeSupporting}
              onDismissNotice={() => setFileNotice(null)}
              uploadWarnings={uploadWarnings}
              onDismissUploadWarnings={() => setUploadWarnings([])}
              onSkillChanged={showSkill}
            />
          ) : skill && hasFeedbackView(skill) && detailView === "feedback" ? (
            <div className="flex flex-col gap-4 p-4">
              <TesterCard
                testers={skill.testers ?? []}
                canAdd={ASSIGN_STATUSES.has(skill.status)}
                onAdd={() => setReviewOpen(true)}
              />
              <EarlierRounds skill={skill} />
              {user && sameOwner(skill.owner, user.email) && (
                <SkillFeedbackLoop
                  skill={skill}
                  busy={busy}
                  onWorking={setBusy}
                  onSkillChanged={reloadSkill}
                  onRerun={runSample}
                  onCompare={compareDocuments}
                />
              )}
              <SkillFileCard
                title="Supporting documents"
                empty="Attach a PDF from the + button in the chat. Testers do not see these creation files."
                files={supporting}
                skillId={skill.id}
                onRemove={(file) => void removeFile(file.id)}
                busy={busy}
              />
              <section className="surface-card overflow-hidden">
                <SkillDocumentReview
                  skill={skill}
                  role="creator"
                  busy={busy}
                  layout="page"
                  openId={freshDocId}
                  onOpened={clearFreshDoc}
                  onGenerate={panelActions.canGenerate ? runSample : undefined}
                  onCompare={panelActions.canCompare ? () => setCompareOpen(true) : undefined}
                  onRevise={reviseFromDocument}
                  onReply={replyToComment}
                />
              </section>
            </div>
          ) : (
            <>
              <MarkdownFile
                headingAction={
                  skill && showsSectionMenus(skill, Boolean(user && sameOwner(skill.owner, user.email)))
                    ? (title, number) => {
                        const index = sectionForHeading(skill.sections, title, number);
                        return index >= 0 ? <SectionSubSkillMenu skill={skill} index={index} busy={busy} onWorking={setBusy} onSaved={showSkill} /> : null;
                      }
                    : undefined
                }
                source={
                  skill?.skill_markdown ||
                  skillMarkdown({
                    name,
                    department,
                    description,
                    instructions,
                    skillType,
                    documents: [
                      ...supporting.map((file) => file.name),
                      ...uploads.map((item) => item.file.name),
                    ],
                  })
                }
              />
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-hairline px-4 py-3">
          {skill && <span className="text-[12px] font-medium text-muted">{versionLabel(skill.version)}</span>}
          {skill?.status === "published" && user && sameOwner(skill.owner, user.email) && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setConfirmVersion(true)}>
              Start new version
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || !skill || !ASSIGN_STATUSES.has(skill.status)}
            onClick={() => (reviewHeldBy.length ? holdReview() : setReviewOpen(true))}
          >
            {(skill?.testers ?? []).length > 0 && !DRAFT_STATUSES.has(skill?.status ?? "") ? "Add Tester" : "Send for MVP Test"}
          </button>
          {skill && DECISION_BADGES[skill.status] ? (
            <span
              className={`inline-flex h-9 items-center rounded-full border px-3.5 text-[13px] font-semibold ${DECISION_BADGES[skill.status].className}`}
            >
              {DECISION_BADGES[skill.status].label}
            </span>
          ) : (
            <HoverHint hint={publicationBlocker(skill)} align="left">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || Boolean(publicationBlocker(skill))}
                onClick={() => setPublishOpen(true)}
              >
                Submit for Admin Review
              </button>
            </HoverHint>
          )}
        </div>
      </section>
      {publishOpen && skill && (
        <PublicationRequest
          skillId={skill.id}
          skill={skill}
          onClose={() => setPublishOpen(false)}
          onGenerated={showSkill}
          onSubmitted={(updated) => {
            showSkill(updated);
            setPublishOpen(false);
            toast.success("Submitted to the Business Administrator for review");
          }}
        />
      )}
      {reviewOpen && skill && ASSIGN_STATUSES.has(skill.status) && (
        <ReviewerPicker
          skillId={skill.id}
          skill={skill}
          currentEmail={user?.email}
          onClose={closeReview}
          onShared={(updated) => {
            showSkill(updated);
            setReviewOpen(false);
            const count = updated.testers?.length ?? 0;
            toast.success(`Sent for review to ${count} SME${count === 1 ? "" : "s"}`);
            if (skillId && updated.id !== skill.id) router.replace(`/skills/${updated.id}`);
          }}
        />
      )}
      {compareOpen && skill && (skill.iterations?.length ?? 0) > 1 && (
        <SkillIterationCompare
          iterations={skill.iterations ?? []}
          skillId={skill.id}
          ownerEmail={skill.owner}
          leftId={comparePair?.left}
          rightId={comparePair?.right}
          onClose={() => {
            setCompareOpen(false);
            setComparePair(null);
          }}
        />
      )}
      {confirmVersion && skill?.status === "published" && (
        <SkillConfirmDialog
          title="Start a new version?"
          body="This skill will leave Approved and go back to Draft. Document Authors will not see it until it is approved again, and existing documents cannot be generated from it until then."
          confirmLabel="Start new version"
          busy={busy}
          onCancel={() => setConfirmVersion(false)}
          onConfirm={() => void startNewVersion()}
        />
      )}
      {actionNotice && (
        <div
          className="overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setActionNotice(null);
          }}
        >
          <div className="modal max-w-[400px]" role="dialog" aria-modal="true" aria-labelledby="action-notice-title">
            <div className="px-5 py-4">
              <h2 id="action-notice-title" className="text-[15px] font-semibold tracking-[-0.011em]">
                Could not complete that
              </h2>
              <p className="mt-2 text-[13px] leading-5 text-[#3f3f46]">{actionNotice.message}</p>
            </div>
            <div className="flex justify-end border-t border-hairline px-5 py-3">
              <button type="button" className="btn btn-primary" onClick={() => setActionNotice(null)}>
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type SkillTester = NonNullable<SkillDetail["testers"]>[number];
type StoredRound = { round: number; testers: { name?: string; email: string; verdict?: string }[]; closed_at?: string };

function EarlierRounds({ skill }: { skill: SkillDetail }) {
  const rounds = ((skill as SkillDetail & { test_rounds?: StoredRound[] }).test_rounds ?? []).filter((item) => item.testers.length > 0);
  if (!rounds.length) return null;
  return (
    <section className="surface-card overflow-hidden">
      <div className="px-5 py-4">
        <h2 className="card-title">Earlier MVP Test rounds</h2>
        <p className="mt-1 text-[12px] text-muted">Feedback from rounds that finished before this one.</p>
      </div>
      <ul className="border-t border-hairline">
        {rounds.map((item, index) => (
          <li key={`${item.round}-${item.closed_at ?? index}`} className="border-t border-hairline px-5 py-3 first:border-t-0">
            <p className="text-[12px] font-semibold text-ink">Round {item.round}</p>
            <ul className="mt-1 space-y-1">
              {item.testers.map((tester) => (
                <li key={tester.email} className="text-[13px] text-[#374151]">
                  <span className="font-medium">{tester.name || tester.email}</span>
                  {tester.verdict ? ` — ${tester.verdict}` : ""}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TesterCard({
  testers,
  canAdd,
  onAdd,
}: {
  testers: SkillTester[];
  canAdd?: boolean;
  onAdd?: () => void;
}) {
  const done = testers.filter((item) => item.status === "complete").length;
  return (
    <section className="surface-card overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-5 py-4">
        <div>
          <h2 className="card-title">MVP testers</h2>
          <p className="mt-1 text-[12px] text-muted">
            {testers.length === 0 ? "No testers assigned" : `${done} of ${testers.length} complete`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-[#f4f4f5] px-2.5 py-1 text-[12px] font-medium text-[#3f3f46]">
            MVP Test
          </span>
          {canAdd && onAdd && (
            <button type="button" className="btn btn-secondary" onClick={onAdd}>
              Add Tester
            </button>
          )}
        </div>
      </div>
      {testers.length === 0 ? (
        <p className="border-t border-hairline px-5 py-4 text-[13px] text-muted">Send the skill for MVP Test to assign testers.</p>
      ) : (
        <PagedBlock rows={testers}>
          {(rows) => (
            <ul className="border-t border-hairline">
              {rows.map((item) => (
                <li key={item.email} className="flex items-center gap-3 border-t border-hairline px-5 py-3 first:border-t-0">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#f6f3ff] text-[11px] font-semibold text-[#5b21b6]">
                    {item.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("") || "SME"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-[#111]">{item.name}</span>
                      <VerdictBadge verdict={item.verdict} />
                    </p>
                    <p className="truncate text-[12px] text-muted">{parseVerdict(item.verdict).note || item.email}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${item.status === "complete" ? "bg-[#ecfdf3] text-[#027a48]" : "bg-[#f4f4f5] text-[#3f3f46]"}`}>
                    {item.status === "complete" ? "Complete" : "Assigned"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </PagedBlock>
      )}
    </section>
  );
}

const LIVE_MODELS_KEY = "docforge-live-chat-models";

function readLiveModels(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = sessionStorage.getItem(LIVE_MODELS_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function rememberLive(current: Set<string>, id: string, live: boolean): Set<string> {
  const next = new Set(current);
  if (live) next.add(id);
  else next.delete(id);
  sessionStorage.setItem(LIVE_MODELS_KEY, JSON.stringify([...next]));
  return next;
}

/** The Skill Studio's two panes in outline while the skill loads: chat on the left, the skill file on the right. */
function StudioSkeleton() {
  return (
    <div className="grid h-full min-h-0 grid-cols-1 bg-white lg:grid-cols-2" aria-busy="true">
      <p className="sr-only" role="status">Opening Skill Studio…</p>
      <section className="flex min-h-0 flex-col border-r border-hairline" aria-hidden>
        <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="text-[15px] font-semibold tracking-[-0.011em] text-ink">Opening Skill Studio…</span>
          </div>
          <div className="skeleton h-8 w-36 rounded-full" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-5 py-5">
          <div className="skeleton h-16 w-[78%] rounded-2xl" />
          <div className="skeleton ml-auto h-10 w-[55%] rounded-2xl" />
          <div className="skeleton h-24 w-[82%] rounded-2xl" />
          <div className="skeleton ml-auto h-10 w-[40%] rounded-2xl" />
          <div className="skeleton h-14 w-[70%] rounded-2xl" />
        </div>
        <div className="px-4 pb-4">
          <div className="skeleton h-12 w-full rounded-full" />
        </div>
      </section>
      <section className="hidden min-h-0 flex-col bg-[#fafafa] lg:flex" aria-hidden>
        <div className="flex items-center justify-between gap-3 border-b border-hairline bg-white px-4 py-3">
          <div className="skeleton h-5 w-40" />
          <div className="skeleton h-8 w-64 rounded-full" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-6 py-5">
          {[46, 62, 38, 70, 0, 30, 88, 80, 84, 0, 34, 76, 68].map((width, index) =>
            width ? <div key={index} className="skeleton h-3.5" style={{ width: `${width}%` }} /> : <div key={index} className="h-2" />
          )}
        </div>
        <div className="flex gap-2 border-t border-hairline bg-white px-4 py-3">
          <div className="skeleton h-9 w-32 rounded-full" />
          <div className="skeleton h-9 w-36 rounded-full" />
        </div>
      </section>
    </div>
  );
}

// skill.md, line by line. `headingAction` puts a control at the end of each section heading ("## 3. Efficacy").
function MarkdownFile({ source, headingAction }: { source: string; headingAction?: (title: string, number: number) => React.ReactNode }) {
  const rows: { line: string; fence: boolean; inFront: boolean }[] = [];
  let fence = false;
  let front = 0;
  for (const line of source.split("\n")) {
    if (line.startsWith("```")) fence = !fence;
    else if (!fence && line.trim() === "---") front += 1;
    rows.push({ line, fence, inFront: front % 2 === 1 });
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto py-3 font-mono text-[12.5px] leading-6">
      {rows.map(({ line, fence, inFront }, index) => {
        const heading = headingAction && !fence && !inFront ? sectionHeading(line) : null;
        return (
          <div key={index} className="grid grid-cols-[2.5rem_1fr_auto] items-start hover:bg-[#f4f4f5]">
            <span className="select-none pr-3 text-right text-[#c4c4c8]">{index + 1}</span>
            <span className="pr-4 whitespace-pre-wrap break-words">{colorMarkdown(line, { fence, inFront })}</span>
            <span className="pr-3">{heading ? headingAction!(heading.title, heading.number) : null}</span>
          </div>
        );
      })}
    </div>
  );
}

function colorMarkdown(line: string, state: { fence: boolean; inFront: boolean }) {
  if (state.fence || line.startsWith("```")) return <span className="text-[#0f766e]">{line || " "}</span>;
  if (line.trim() === "---") return <span className="text-[#a1a1aa]">{line}</span>;
  if (state.inFront) {
    const split = line.indexOf(":");
    if (split > 0) {
      return (
        <>
          <span className="text-[#7c3aed]">{line.slice(0, split)}</span>
          <span className="text-[#a1a1aa]">:</span>
          <span className="text-[#1d4ed8]">{line.slice(split + 1)}</span>
        </>
      );
    }
  }
  if (/^#{1,6}\s/.test(line)) return <span className="font-semibold text-[#6d28d9]">{line}</span>;
  if (/^\s*[-*]\s/.test(line)) {
    const mark = line.match(/^\s*[-*]\s/)?.[0] ?? "";
    return (
      <>
        <span className="text-[#b45309]">{mark}</span>
        <span>{line.slice(mark.length)}</span>
      </>
    );
  }
  return <span>{paintInline(line)}</span>;
}

function paintInline(line: string) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <span key={index} className="font-semibold text-[#111827]">{part}</span>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <span key={index} className="text-[#be123c]">{part}</span>;
    }
    return <span key={index}>{part}</span>;
  });
}

function skillMarkdown(input: {
  name: string;
  department: string;
  description: string;
  instructions: string;
  skillType: string;
  documents: string[];
}): string {
  const title = input.name.trim() || "Untitled skill";
  const front = [
    "---",
    `title: ${title}`,
    ...(input.department.trim() ? [`department: ${input.department.trim()}`] : []),
    `type: ${input.skillType === "sub" ? "sub" : "orchestration"}`,
    "---",
    "",
  ];
  const body = [input.description.trim(), input.instructions.trim()].filter(Boolean).join("\n\n");
  return `${front.join("\n")}${body || "Describe the skill in the chat. It is written here."}\n`;
}
