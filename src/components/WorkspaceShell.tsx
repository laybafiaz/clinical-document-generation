"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type {
  CorrectionType,
  DocumentMeta,
  ModelId,
  Skill,
  Unit,
  UnitStatus,
} from "@/lib/types";
import { api } from "@/lib/client/api";
import { backend, type BackendDocumentDetail } from "@/lib/client/backend";
import { useGenerateStream, type GenerateStreamArgs } from "@/lib/client/useGenerateStream";
import { retrySections } from "@/lib/client/resume";
import { getQuestions } from "@/lib/client/questions";
import { needsAsking, type QuestionsView } from "@/lib/questions";
import { AnswersPanel, QuestionsPanel, headerGenerate } from "./questions";
import { DecisionsPanel } from "./decisions";
import DocumentCanvas from "@/components/DocumentCanvas";
import { SectionTree } from "./SectionTree";
import { ReviewDrawer, type ActionExtras } from "./ReviewDrawer";
import { SkillTab } from "./SkillTab";
import { TelemetryStrip } from "./TelemetryStrip";
import { ChecksStrip } from "./ChecksStrip";
import { DocumentWorkspace } from "./DocumentWorkspace";
import { documentOpening } from "./documentOpening";
import { DocumentChat, type ChatActionOptions } from "./DocumentChat";
import { modelLabel } from "@/lib/adapters/models";
import { initialLive, liveFor, liveGeneration, liveReducer } from "./orchestration/live";
import { useAuth } from "@/contexts/AuthContext";
import { showsReviewDrawer, tabAfterSelect, type WorkspaceTab } from "./workspaceTab";
import { useDocumentFiles } from "./DocumentFiles";
import { DocumentSharing } from "./DocumentSharing";
import {
  getSharing,
  sectionBlock,
  sharingNotice,
  type SharingView,
} from "@/lib/client/documentSharing";

// "How it's built": loaded only when its tab is opened.
const OrchestrationPanel = dynamic(() => import("./orchestration/OrchestrationPanel"), { ssr: false });

type Phase = "setup" | "questions" | "generating" | "review";

// The shell deep-loads a persisted document straight into review (/docgen/[docId], a Skill Studio sample).
// New documents start at /docgen/new (NewDocumentForm) or on Home, never here.
export default function WorkspaceShell({
  initialDocId,
  autogenerate = false,
}: {
  initialDocId?: string;
  autogenerate?: boolean;
}) {
  const { user, can, canAccess } = useAuth();
  // --- document state --------------------------------------------------------
  const [skill, setSkill] = useState<Skill | null>(null);
  const [modelId, setModelId] = useState<ModelId>("gemini-3.1-flash-lite");
  const [phase, setPhase] = useState<Phase>("setup");
  const [doc, setDoc] = useState<DocumentMeta | null>(null);
  const [units, setUnits] = useState<Record<string, Unit>>({}); // by sectionId
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());

  // --- review state ----------------------------------------------------------
  const [tab, setTab] = useState<WorkspaceTab>("sections");
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [filter, setFilter] = useState<UnitStatus | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [checksKey, setChecksKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Where the last generation stopped, so Generate Again resumes there instead of from the first section.
  const [resumeFrom, setResumeFrom] = useState<string | undefined>(undefined);
  // The sections the last run asked for (a skill edit regenerates only its affected ones), so a retry stays inside them.
  const [requestedIds, setRequestedIds] = useState<string[] | undefined>(undefined);
  const [rosterDoc, setRosterDoc] = useState<BackendDocumentDetail | null>(null);
  // The first generation, held while the author answers what the skill asks.
  const [asking, setAsking] = useState<{ view: QuestionsView; args: GenerateStreamArgs } | null>(null);
  // The document agents' progress, for "How it's built", kept whichever tab is open.
  const [live, dispatchLive] = useReducer(liveReducer, undefined, initialLive);
  // Who writes this document and what the signed-in person may change (DF-73). Null until loaded, or when
  // it cannot be: the page then behaves as before and the server still refuses what it must.
  const [sharing, setSharing] = useState<SharingView | null>(null);
  const docFiles = useDocumentFiles(doc?.id, doc?.owner);

  const { start, streaming, active: streamActive } = useGenerateStream({
    onAgents: dispatchLive,
    onUnit: (u) => {
      setUnits((prev) => ({ ...prev, [u.sectionId]: u }));
      setInFlight((prev) => {
        const next = new Set(prev);
        next.delete(u.sectionId);
        return next;
      });
    },
    onDone: () => {
      setResumeFrom(undefined);
      setRequestedIds(undefined);
      setPhase("review");
      setInFlight(new Set());
      setChecksKey((k) => k + 1);
    },
    onError: (message, nextSectionId) => {
      setError(message);
      setResumeFrom(nextSectionId);
      setInFlight(new Set());
      setPhase((p) => (p === "generating" ? "review" : p));
    },
  });

  // Every generation starts here, so "How it's built" clears the last attempt's status and totals before this
  // one's first event (live.ts started), and learns when its stream has ended.
  const startGeneration = useMemo(() => liveGeneration(start, dispatchLive), [start]);
  // The live state of this document only; another document's is never shown here.
  const docLive = liveFor(live, doc?.id);

  // The first generation waits for the author when the skill asks anything that
  // is neither answered nor skipped (components/questions). Without a questions
  // view it generates as before: unanswered inputs come back NEEDS_AUTHOR.
  const firstGeneration = useCallback(
    async (args: GenerateStreamArgs) => {
      const view = await getQuestions(args.docId).catch(() => null);
      if (view && needsAsking(view)) {
        setAsking({ view, args });
        setPhase("questions");
        return;
      }
      setPhase("generating");
      setInFlight(new Set(args.sectionIds));
      void startGeneration(args);
    },
    [startGeneration]
  );

  // --- data loading ----------------------------------------------------------
  // Deep link: load the persisted document straight into review.
  useEffect(() => {
    if (!initialDocId) return;
    let alive = true;
    api
      .getDocument(initialDocId)
      .then(({ doc: d, units: u, skill: s }) => {
        if (!alive) return;
        setDoc(d);
        getSharing(d.id)
          .then((view) => {
            if (alive) setSharing(view);
          })
          .catch(() => {});
        setSkill(s);
        setModelId(d.modelId);
        setUnits(Object.fromEntries(u.map((x) => [x.sectionId, x])));
        const fresh = u.length > 0 && u.every((unit) => unit.status === "PENDING" && !unit.contentMd);
        if (autogenerate && fresh) {
          void firstGeneration({
            docId: d.id,
            sectionIds: u.map((unit) => unit.sectionId),
          });
        } else {
          setPhase("review");
        }
      })
      .catch(async (err) => {
        try {
          const found = await backend.getDocument(initialDocId);
          if (!alive) return;
          setRosterDoc(found);
          setError(null);
        } catch {
          if (alive)
            setError(
              err instanceof Error
                ? `${err.message} - it may not have been persisted.`
                : String(err)
            );
        }
      });
    return () => {
      alive = false;
    };
  }, [initialDocId, autogenerate, firstGeneration]);

  // --- section selection: scroll the canvas + open the drawer -----------------
  const selectSection = useCallback((id: string) => {
    setActiveSectionId(id);
    // The canvas anchors sections by id + data-section-id (renderer contract).
    const scrollTo = (behavior: ScrollBehavior) => {
      const el =
        document.getElementById(id) ??
        document.querySelector(`[data-section-id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ behavior, block: "start" });
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => scrollTo(reduced ? "auto" : "smooth"));
    // Opening the drawer narrows the canvas column and reflows the text -
    // re-anchor once the layout settles so the section stays in view.
    window.setTimeout(() => scrollTo("auto"), 220);
  }, []);

  // --- review actions ----------------------------------------------------------
  const activeUnit = activeSectionId ? (units[activeSectionId] ?? null) : null;
  const activeSection = skill?.sections.find((s) => s.id === activeSectionId);

  async function saveUnitAction(
    target: Unit,
    type: CorrectionType,
    after?: string,
    reason?: string,
    assistNotes?: string,
    extras?: ActionExtras
  ): Promise<Unit> {
    const { unit } = await api.unitAction(target.id, {
      type,
      after,
      reason,
      actor: user?.email ?? "studio@docforge.dev",
      assistNotes,
      citations: extras?.citations,
      ground: extras?.ground,
      expectedVersion: extras?.expectedVersion,
    });
    setUnits((prev) => ({ ...prev, [unit.sectionId]: unit }));
    setChecksKey((k) => k + 1);
    return unit;
  }

  async function handleAction(
    type: CorrectionType,
    after?: string,
    reason?: string,
    assistNotes?: string,
    extras?: ActionExtras
  ) {
    if (!activeUnit || actionBusy) return;
    setActionBusy(true);
    setError(null);
    try {
      await saveUnitAction(activeUnit, type, after, reason, assistNotes, extras);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  }

  // The chat reports its own failures, so errors go back to it.
  async function chatAction(target: Unit, type: CorrectionType, options: ChatActionOptions = {}): Promise<Unit> {
    setActionBusy(true);
    try {
      return await saveUnitAction(target, type, options.after, options.reason, options.assistNotes, options.extras);
    } finally {
      setActionBusy(false);
    }
  }

  // --- redraft named sections -------------------------------------------------
  // Every redraft goes through startGeneration, so "How it's built" shows it and Generate Again retries inside it.
  // Resolves true when the redraft finished (components/decisions keeps its pending list otherwise).
  async function redraftSections(sectionIds: string[], { showDocument }: { showDocument: boolean }): Promise<boolean> {
    if (!doc || !skill) return false;
    const known = sectionIds.filter((id) => skill.sections.some((s) => s.id === id));
    if (!known.length) return true;
    if (showDocument) setTab("sections");
    setFilter(null);
    setResumeFrom(undefined);
    setRequestedIds(known);
    setInFlight(new Set(known));
    return startGeneration({ docId: doc.id, sectionIds: known, regenerate: true });
  }

  // --- answers or decisions changed -> regenerate the sections they touch ------
  function regenerateSections(sectionIds: string[]): Promise<boolean> {
    return redraftSections(sectionIds, { showDocument: true });
  }

  // The chat's "regenerate" keeps the author in the chat; the canvas still streams the new draft.
  function chatRegenerate(sectionIds: string[]): void {
    void redraftSections(sectionIds, { showDocument: false });
  }

  const orderedUnits = useMemo(() => {
    if (!skill) return [];
    return skill.sections
      .map((s) => units[s.id])
      .filter((u): u is Unit => Boolean(u));
  }, [skill, units]);

  // The header's Generate button never skips the questions (components/questions/generateGate), except for an
  // invited author: the answers are the owner's, and the server refuses theirs.
  const generated = orderedUnits.some((unit) => unit.contentMd);
  const headerAction = headerGenerate({ phase, busy: streamActive, generated });
  const opening = documentOpening(initialDocId, error);

  // --- sharing: what the signed-in person may change ----------------------------
  const invited = sharing?.me.role === "collaborator";
  const writableIds = useMemo(
    () =>
      (skill?.sections ?? [])
        .map((section) => section.id)
        .filter((id) => !sectionBlock(sharing, id)),
    [skill, sharing]
  );
  const sectionTags = useMemo(() => {
    if (!sharing || sharing.me.role === "reader") return undefined;
    const tags: Record<string, string> = {};
    for (const section of sharing.sections) {
      if (sharing.locked_section_ids.includes(section.id)) tags[section.id] = "Locked";
      else if (invited && sharing.me.editable_section_ids.includes(section.id)) tags[section.id] = "Yours";
    }
    return tags;
  }, [sharing, invited]);
  const hasContent = orderedUnits.some(
    (unit) => unit.contentMd && writableIds.includes(unit.sectionId)
  );

  // ---------------------------------------------------------------------------
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* top bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-hairline bg-white px-5">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/docgen"
            className="text-[17px] font-semibold tracking-tight hover:text-accent"
          >
            DocGen
          </Link>
          <span className="h-4 w-px bg-hairline" aria-hidden />
          {skill && (
            <span className="truncate text-[13px] text-muted">
              {skill.title}
            </span>
          )}
          {doc && (
            <span className="id-chip">
              {doc.id} · skill v{doc.skillRev}
            </span>
          )}
          {doc && (
            <span className="inline-flex items-center gap-[5px] whitespace-nowrap rounded-full bg-[#f3eeff] px-2 py-[2px] font-mono text-[10.5px] font-medium text-[#6b38fb]">
              <span
                className="h-1.5 w-1.5 rounded-full bg-cerulean animate-[pulse_1.2s_ease-in-out_infinite_alternate]"
                aria-hidden
              />
              {modelLabel(modelId)}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {doc && skill && writableIds.length > 0 && (
            <button
              type="button"
              className="btn btn-ai"
              disabled={headerAction === "disabled"}
              onClick={() => {
                if (headerAction === "askFirst" && !invited) {
                  void firstGeneration({ docId: doc.id, sectionIds: writableIds });
                  return;
                }
                const sectionIds = retrySections(writableIds, requestedIds, resumeFrom);
                setPhase("generating");
                setInFlight(new Set(sectionIds));
                setResumeFrom(undefined);
                setRequestedIds(sectionIds);
                void startGeneration({
                  docId: doc.id,
                  sectionIds,
                  regenerate: orderedUnits.some((unit) => sectionIds.includes(unit.sectionId) && unit.contentMd),
                });
              }}
            >
              {streamActive
                ? "Generating…"
                : invited
                  ? hasContent
                    ? "Generate My Sections Again"
                    : "Generate My Sections"
                  : generated
                    ? "Generate Again"
                    : "Generate Document"}
            </button>
          )}
          {doc && streamActive && docLive?.status === "running" && tab !== "built" && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab("built")}>
              Watch the agents
            </button>
          )}
          {doc && sharing?.me.role === "owner" && (
            <DocumentSharing docId={doc.id} sharing={sharing} onChange={setSharing} />
          )}
          {doc && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                window.open(`/api/documents/${doc.id}/export?format=docx`)
              }
            >
              Export Word
            </button>
          )}
        </div>
      </header>

      {phase === "setup" && rosterDoc ? (
        <DocumentWorkspace document={rosterDoc} />
      ) : phase === "setup" ? (
        <div className="create-shell">
          <div className="surface-card create-card">
            <p className="eyebrow">DocGen</p>
            {opening.state === "loading" ? (
              <p className="create-lede" role="status">
                Opening the document…
              </p>
            ) : (
              <>
                <h1 className="title-mark">This document could not be opened</h1>
                <p
                  className="mb-4 rounded-lg bg-[#fdecea] px-3 py-2 text-[13px] text-status-author"
                  role="alert"
                >
                  {opening.message}
                </p>
                <div className="create-actions">
                  <Link href="/" className="btn btn-secondary">
                    Back to Home
                  </Link>
                  {canAccess("docgen") && can("docgen.create") && (
                    <Link href="/docgen/new" className="btn btn-primary">
                      Start a new document
                    </Link>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
      /* workspace */
      <div className="flex min-h-0 flex-1">
        {/* left pane */}
        <aside className="flex w-[300px] shrink-0 flex-col border-r border-hairline bg-surface">
              <div className="border-b border-hairline px-4 py-2.5">
                <div className="seg" role="tablist" aria-label="Left pane view">
                  <button
                    type="button"
                    className="seg-btn"
                    role="tab"
                    aria-selected={tab === "sections"}
                    onClick={() => setTab("sections")}
                  >
                    Sections
                  </button>
                  <button
                    type="button"
                    className="seg-btn"
                    role="tab"
                    aria-selected={tab === "chat"}
                    onClick={() => setTab("chat")}
                  >
                    Chat
                  </button>
                  <button
                    type="button"
                    className="seg-btn"
                    role="tab"
                    aria-selected={tab === "skill"}
                    onClick={() => setTab("skill")}
                  >
                    Skill
                  </button>
                  {doc && (
                    <button
                      type="button"
                      className="seg-btn"
                      role="tab"
                      aria-selected={tab === "built"}
                      onClick={() => setTab("built")}
                    >
                      How it&apos;s built
                    </button>
                  )}
                </div>
              </div>

              {(tab === "sections" || tab === "built") && skill ? (
                <SectionTree
                  sections={skill.sections}
                  tags={sectionTags}
                  units={units}
                  inFlight={inFlight}
                  activeSectionId={activeSectionId}
                  showStatus
                  showFilters={phase === "review"}
                  filter={filter}
                  onFilterChange={setFilter}
                  onSelect={(id) => {
                    setTab(tabAfterSelect);
                    selectSection(id);
                  }}
                />
              ) : tab === "skill" && skill ? (
                <SkillTab skill={skill} />
              ) : null}

              {skill && doc && (
                <div className={tab === "chat" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                  <DocumentChat
                    skill={skill}
                    units={units}
                    activeSectionId={activeSectionId}
                    disabled={streamActive || actionBusy}
                    onSelectSection={selectSection}
                    onAction={chatAction}
                    onRegenerate={chatRegenerate}
                    files={docFiles.canView ? { docId: doc.id, state: docFiles } : undefined}
                    blocked={(sectionId) => sectionBlock(sharing, sectionId)}
                  />
                </div>
              )}

              <div className="mt-auto flex shrink-0 items-center gap-1.5 overflow-hidden border-t border-hairline px-3 py-[9px] font-mono text-[10.5px] whitespace-nowrap text-muted">
                <TelemetryStrip />
                {doc && phase === "review" && (
                  <ChecksStrip docId={doc.id} refreshKey={checksKey} />
                )}
              </div>
        </aside>

        <main className="relative flex min-w-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {error && (
              <div
                className="flex items-center justify-between gap-3 border-b border-status-author/30 bg-status-author/8 px-4 py-2 text-[12.5px] text-status-author"
                role="alert"
              >
                <span className="truncate">{error}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm shrink-0"
                  onClick={() => setError(null)}
                >
                  Dismiss
                </button>
              </div>
            )}

            {sharingNotice(sharing) && (
              <p className="border-b border-hairline bg-surface px-4 py-2 text-[12.5px] text-muted" role="note">
                {sharingNotice(sharing)}
              </p>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto bg-canvas">
              <div className="mx-auto max-w-[820px] px-7 pb-[72px] pt-9">
                {phase === "questions" && asking ? (
                  <QuestionsPanel
                    key={asking.args.docId}
                    docId={asking.args.docId}
                    initialView={asking.view}
                    onGenerate={() => {
                      const { args } = asking;
                      setAsking(null);
                      setPhase("generating");
                      setInFlight(new Set(args.sectionIds));
                      void startGeneration(args);
                    }}
                  />
                ) : doc && skill && tab === "built" ? (
                  <OrchestrationPanel docId={doc.id} live={docLive} />
                ) : doc && skill ? (
                  <>
                    {phase === "review" && (
                      <>
                        <AnswersPanel
                          docId={doc.id}
                          disabled={streamActive}
                          readOnly={Boolean(sharing && sharing.me.role !== "owner")}
                          onRegenerate={regenerateSections}
                        />
                        <DecisionsPanel
                          docId={doc.id}
                          refreshKey={orderedUnits.map((unit) => `${unit.sectionId}@${unit.updatedAt}`).join("|")}
                          disabled={streamActive}
                          canDecide={(sectionId) => !sectionBlock(sharing, sectionId)}
                          onRedraft={regenerateSections}
                        />
                      </>
                    )}
                    <DocumentCanvas
                      doc={doc}
                      skill={skill}
                      units={orderedUnits}
                      activeSectionId={activeSectionId ?? undefined}
                      streaming={streaming}
                      onSelectSection={selectSection}
                    />
                  </>
                ) : (
                  <EmptyCanvas skill={skill} />
                )}
              </div>
            </div>
          </div>

          {activeUnit && showsReviewDrawer(tab) && (
            <ReviewDrawer
              key={activeUnit.id}
              unit={activeUnit}
              section={activeSection}
              blocked={sectionBlock(sharing, activeUnit.sectionId)}
              busy={actionBusy || streamActive}
              onClose={() => setActiveSectionId(null)}
              onAction={handleAction}
            />
          )}
        </main>
      </div>
      )}
    </div>
  );
}

// White paper placeholder shown before a document exists. Once a skill is
// selected it previews the paper with the skill's section headings.
function EmptyCanvas({ skill }: { skill: Skill | null }) {
  return (
    <div className="mx-auto min-h-[70vh] max-w-[820px] rounded-xl border border-hairline bg-surface px-12 py-12 shadow-[0_2px_12px_rgba(11,37,69,0.06)]">
      {skill ? (
        <>
          <div className="mb-10 border-b border-hairline pb-3">
            <p className="eyebrow mb-1">Draft preview</p>
            <h1 className="text-[24px] font-semibold tracking-tight">
              {skill.title}
            </h1>
          </div>
          {skill.sections.map((s) => (
            <div key={s.id} className="mb-9">
              <h2 className="font-semibold text-[17px] text-muted">
                {s.heading}
              </h2>
              <div className="skeleton mt-3 h-3 w-full" />
              <div className="skeleton mt-2 h-3 w-4/5" />
            </div>
          ))}
        </>
      ) : (
        <div className="flex min-h-[60vh] flex-col items-center justify-center text-center">
          <p className="eyebrow mb-2">Canvas</p>
          <p className="max-w-xs text-[13.5px] leading-relaxed text-muted">
            Select a published skill to preview its structure, then generate
            to draft the document here.
          </p>
        </div>
      )}
    </div>
  );
}
