"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AppAlert } from "@/components/AppAlert";
import { useAuth } from "@/contexts/AuthContext";
import { SkillDocumentReview } from "@/components/SkillDocumentReview";
import { SubSkillPackageCard } from "@/components/SubSkillPackageCard";
import { BackendError, backend, type SkillDetail } from "@/lib/client/backend";
import { noticeFromError, type AppNotice } from "@/lib/client/errors";
import { commentPlace } from "@/lib/render/testDocument";
import { isTesterInput, kindLabel, parseVerdict, rejectedByAdmin, skillStageLabel, testResultFiles, versionLabel, type SkillFile } from "@/lib/skillOptimize";
import { VerdictBadge } from "@/components/SkillTestOutcome";
import { toast } from "@/lib/client/toast";

// Only a creator's publication request, after MVP review, reaches this decision.
const REVIEWABLE = new Set(["needs-review"]);

const DECISIONS = [
  { id: "publish", label: "Publish", detail: "Document authors will be able to start documents from it." },
  { id: "reject", label: "Reject", detail: "It goes back to its creator as a Draft, to be revised and tested by the SMEs again." },
  { id: "archive", label: "Archive", detail: "It leaves the review queue and appears under Archived." },
] as const;

type Decision = (typeof DECISIONS)[number]["id"];

// Publish is the one primary action; archiving removes the skill from use, so it is destructive.
const DECISION_BUTTON: Record<Decision, string> = {
  publish: "btn btn-primary",
  reject: "btn btn-secondary",
  archive: "btn btn-danger",
};

// Same stage names as the notifications, in the muted status colours used there.
const STATUS: Record<string, { label: string; className: string }> = {
  draft: { label: "Draft", className: "border-[#e5e7eb] bg-[#f3f4f6] text-[#4b5563]" },
  "mvp-review": { label: "MVP Test", className: "border-[#efdfb8] bg-[#fbf5e7] text-[#8a5d12]" },
  "mvp-complete": { label: "MVP Test Complete", className: "border-[#e5e7eb] bg-[#f3f4f6] text-[#4b5563]" },
  "needs-review": { label: "Admin Review", className: "border-[#efdfb8] bg-[#fbf5e7] text-[#8a5d12]" },
  published: { label: "Approved", className: "border-[#d3e8dc] bg-[#eef6f1] text-[#2e6b4f]" },
  rejected: { label: "Rejected", className: "border-[#efd2cf] bg-[#fbf0ef] text-[#9a3d3a]" },
  archived: { label: "Archived", className: "border-[#e5e7eb] bg-[#f3f4f6] text-[#4b5563]" },
};

const DECISION_TOAST: Record<Decision, string> = {
  publish: "Published",
  reject: "Rejected and sent back to the creator",
  archive: "Archived",
};

const DECIDED_COPY: Record<Decision, string> = {
  publish: "Published. Document authors can now start documents from it.",
  reject: "Rejected. It is back with its creator as a Draft for revisions.",
  archive: "Archived. It has left the review queue.",
};

function skillText(skill: SkillDetail): string {
  if (skill.skill_markdown?.trim()) return skill.skill_markdown;
  const parts = [`# ${skill.name}`];
  if (skill.description.trim()) parts.push(skill.description.trim());
  if (skill.instructions?.trim()) parts.push(skill.instructions.trim());
  for (const section of skill.sections) {
    if (!section.name && !section.content) continue;
    parts.push(`## ${section.name || "Section"}`, section.content);
  }
  return parts.join("\n\n");
}

function personName(email: string): string {
  const local = email.split("@", 1)[0] ?? email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ") || email;
}

function skillFacts(skill: SkillDetail): { label: string; value: string; title?: string }[] {
  const facts: { label: string; value: string; title?: string }[] = [
    { label: "Created by", value: personName(skill.owner), title: skill.owner },
    { label: "Type", value: skill.skill_type === "sub" ? "Sub skill" : "Orchestration skill" },
    { label: "Version", value: versionLabel(skill.version) },
  ];
  if (skill.document_type?.trim()) facts.push({ label: "Document", value: skill.document_type.trim() });
  if (skill.department?.trim()) facts.push({ label: "Department", value: skill.department.trim() });
  return facts;
}

function testingSummary(skill: SkillDetail) {
  const testers = skill.testers ?? [];
  const roots = (skill.comments ?? []).filter((item) => !item.parent_id);
  const iterations = skill.iterations ?? [];
  const open = roots.filter((item) => item.status === "open" || item.status === "outstanding").length;
  const byStatus = (status: string) => roots.filter((item) => (item.status || "open") === status).length;
  const unfinished = testers.filter((item) => item.status !== "complete").length;
  const attached = iterations.findIndex((item) => item.id === skill.publication_document);
  const smeDocuments = iterations.filter((item) => item.generated_by).length;
  const warnings = [
    ...(testers.length === 0 ? ["No SME has tested this skill."] : []),
    ...(skill.status === "needs-review" && attached < 0 ? ["The creator did not attach a test document."] : []),
    ...(unfinished ? [`${unfinished} of ${testers.length} SME${testers.length === 1 ? " has" : "s have"} not finished testing.`] : []),
    ...(open ? [`${open} comment${open === 1 ? " is" : "s are"} still open.`] : []),
  ];
  return {
    stats: [
      { label: "SMEs finished", value: `${testers.length - unfinished} of ${testers.length}` },
      {
        label: "Outcomes",
        value: (() => {
          const outcomes = testers.map((item) => parseVerdict(item.verdict).outcome);
          const passed = outcomes.filter((item) => item === "passed").length;
          const revisions = outcomes.filter((item) => item === "revisions").length;
          return revisions ? `${passed} passed · ${revisions} need revisions` : `${passed} passed`;
        })(),
      },
      { label: "SME test documents", value: String(smeDocuments) },
      { label: "Comments", value: String(roots.length) },
      { label: "Open", value: String(byStatus("open")) },
      { label: "Resolved", value: String(byStatus("resolved")) },
      { label: "Outstanding", value: String(byStatus("outstanding")) },
    ],
    warnings,
  };
}

function ResultFile({ skillId, file }: { skillId: string; file: SkillFile }) {
  return (
    <li className="flex items-center justify-between gap-3 py-1.5 text-[13px]">
      <a href={backend.skillFileUrl(skillId, file.id)} className="min-w-0 truncate font-medium text-[#111] hover:text-[#6b38fb]">
        {file.name}
      </a>
      <span className="shrink-0 text-[12px] text-muted">{kindLabel(file.kind)}</span>
    </li>
  );
}

type SkillComment = NonNullable<SkillDetail["comments"]>[number];

function documentLabel(skill: SkillDetail, iterationId?: string): string {
  if (iterationId && iterationId === skill.publication_document) return "Attached document";
  const index = (skill.iterations ?? []).findIndex((item) => item.id === iterationId);
  return index >= 0 ? `Document ${index + 1}` : "";
}

function CommentItem({ skill, comment, showAuthor }: { skill: SkillDetail; comment: SkillComment; showAuthor: boolean }) {
  const place = [documentLabel(skill, comment.iteration_id), commentPlace(comment)].filter(Boolean).join(" · ");
  return (
    <li className="py-2 text-[13px]">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[12px] font-medium text-[#5b21b6]">
          {showAuthor ? `${comment.author_name} · ${place}` : place}
        </span>
        <span className="shrink-0 text-[12px] capitalize text-muted">{comment.status || "open"}</span>
      </div>
      <p className="mt-1 whitespace-pre-wrap leading-5 text-[#374151]">{comment.body}</p>
      {(skill.comments ?? [])
        .filter((reply) => reply.parent_id === comment.id)
        .map((reply) => (
          <p key={reply.id} className="mt-2 whitespace-pre-wrap border-l-2 border-[#efe6ff] pl-3 leading-5 text-[#374151]">
            <span className="font-medium">{reply.author_name}:</span> {reply.body}
          </p>
        ))}
    </li>
  );
}

export function SkillReview({ skillId, readOnly = false }: { skillId: string; readOnly?: boolean }) {
  const { can } = useAuth();
  const [skill, setSkill] = useState<SkillDetail | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "missing" | "failed">("loading");
  const [notice, setNotice] = useState<AppNotice | null>(null);
  const [pending, setPending] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    backend
      .getSkill(skillId)
      .then((row) => {
        if (!alive) return;
        setSkill(row);
        setLoadState("ready");
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof BackendError && (err.status === 404 || err.status === 403)) {
          setLoadState("missing");
          return;
        }
        setLoadState("failed");
        setNotice(noticeFromError(err, "page"));
      });
    return () => {
      alive = false;
    };
  }, [skillId]);

  async function decide(decision: Decision) {
    if (!skill) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await backend.decideSkill(skill.id, decision);
      setSkill(next);
      setPending(null);
      setSaved(`${next.name}: ${DECIDED_COPY[decision]}`);
      toast.success(DECISION_TOAST[decision]);
    } catch (err) {
      setNotice(noticeFromError(err, "actions"));
    } finally {
      setBusy(false);
    }
  }

  if (loadState === "loading") {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-[14px] text-muted">Opening skill for review…</p>
      </div>
    );
  }

  if (loadState === "failed") {
    return (
      <div className="mx-auto w-full max-w-[480px] px-6 py-10">
        <h1 className="text-[22px] font-bold tracking-[-0.03em]">Could not open this skill</h1>
        {notice && (
          <div className="mt-4">
            <AppAlert notice={notice} />
          </div>
        )}
      </div>
    );
  }

  if (loadState === "missing" || !skill) {
    return (
      <div className="mx-auto flex h-full max-w-[480px] flex-col items-center justify-center px-6 text-center">
        <h1 className="text-[22px] font-bold tracking-[-0.03em]">Skill not found</h1>
        <p className="mt-2 text-[14px] text-muted">This skill is no longer available for review.</p>
        <Link href="/" className="btn btn-primary mt-5 inline-flex">
          Back to Home
        </Link>
      </div>
    );
  }

  const reviewable = !readOnly && can("skill.publish") && REVIEWABLE.has(skill.status);
  const chosen = DECISIONS.find((item) => item.id === pending);
  const roots = (skill.comments ?? []).filter((item) => !item.parent_id);
  const summary = testingSummary(skill);
  // The Business Administrator reads only the test document the creator attached to the request. A read-only
  // viewer (a document author, or an SME not testing this skill) sees none of the creator's documents.
  const attachedDocument = (skill.iterations ?? []).find((item) => item.id === skill.publication_document);
  const attachedView = attachedDocument
    ? {
        ...skill,
        iterations: [attachedDocument],
        comments: (skill.comments ?? []).filter((item) => item.iteration_id === attachedDocument.id),
      }
    : null;
  const testFiles = [
    ...testResultFiles(skill.files ?? []),
    ...(skill.files ?? []).filter((file) => isTesterInput(file.kind)),
  ];
  const testerEmails = new Set((skill.testers ?? []).map((tester) => tester.email.toLowerCase()));
  const otherTestFiles = testFiles.filter((file) => !testerEmails.has((file.uploaded_by ?? "").toLowerCase()));
  const otherComments = roots.filter((item) => !testerEmails.has((item.author_email ?? "").toLowerCase()));

  const status = STATUS[skill.status] ?? { label: skill.status, className: STATUS.draft.className };
  const stage = { ...status, label: skillStageLabel(skill), className: rejectedByAdmin(skill) ? STATUS.rejected.className : status.className };

  return (
    // The page scrolls; the cards inside keep their natural height and never shrink.
    <div className="h-full min-h-0 overflow-y-auto">
    <div className="mx-auto grid w-full max-w-[880px] gap-4 px-6 py-6">
      <Link href="/" className="w-fit text-[13px] font-medium text-[#6b38fb] no-underline hover:text-[#5529e0]">
        ← Back to Home
      </Link>

      <header className="surface-card px-5 py-5">
        <div className="flex items-start gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-[#f6f3ff] text-[#5b21b6]" aria-hidden>
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none">
              <path d="M7 3.5h7.2L19 8.2V20.5H7V3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
              <path d="M14 3.8V8.2h4.3M9.5 12.5h6M9.5 16h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold tracking-[0.08em] text-muted uppercase">Skill review</p>
                <h1 className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-ink">{skill.name}</h1>
              </div>
              <span className={`shrink-0 rounded-full border px-2.5 py-1 text-[12px] font-medium ${stage.className}`}>
                {stage.label}
              </span>
            </div>
            <p className={`mt-2 max-w-[640px] text-[14px] leading-6 ${skill.description.trim() ? "text-[#374151]" : "italic text-muted"}`}>
              {skill.description.trim() || "The creator has not added a description."}
            </p>
            <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-[12px]">
              {skillFacts(skill).map((fact) => (
                <div key={fact.label} className="min-w-0">
                  <dt className="text-muted">{fact.label}</dt>
                  <dd className="mt-0.5 truncate font-medium text-ink" title={fact.title}>
                    {fact.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </header>

      {saved && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d3e8dc] bg-[#eef6f1] px-4 py-3">
          <p className="text-[13px] font-medium text-[#2e6b4f]">{saved}</p>
          <Link href="/" className="text-[13px] font-semibold text-[#2e6b4f] underline underline-offset-2">
            Back to Home
          </Link>
        </div>
      )}
      {notice && <AppAlert notice={notice} onDismiss={() => setNotice(null)} />}

      <section className="surface-card px-5 py-4">
        <h2 className="text-[13px] font-semibold">SME testing</h2>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {summary.stats.map((stat) => (
            <div key={stat.label} className="rounded-lg border border-hairline bg-[#fbfbfc] px-3 py-2">
              <dt className="text-[11px] font-medium text-muted">{stat.label}</dt>
              <dd className="mt-0.5 text-[15px] font-semibold text-[#111]">{stat.value}</dd>
            </div>
          ))}
        </dl>
        {(skill.testers ?? []).length === 0 ? (
          <p className="mt-3 text-[13px] text-muted">No SME testers assigned yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-hairline">
            {(skill.testers ?? []).map((tester) => {
              const email = tester.email.toLowerCase();
              const files = testFiles.filter((file) => (file.uploaded_by ?? "").toLowerCase() === email);
              const documents = (skill.iterations ?? []).filter((item) => item.generated_by && item.generated_by === tester.name).length;
              const own = roots.filter((item) => (item.author_email ?? "").toLowerCase() === email);
              const comments = own.length;
              return (
                <li key={tester.email} className="py-3 text-[13px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium">{tester.name || tester.email}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tester.status === "complete" ? "bg-[#ecfdf3] text-[#027a48]" : "bg-[#f4f4f5] text-[#3f3f46]"}`}
                    >
                      {tester.status === "complete" ? "Complete" : "In progress"}
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] text-muted">
                    {documents} test document{documents === 1 ? "" : "s"} · {comments} comment{comments === 1 ? "" : "s"}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] leading-5 text-[#374151]">
                    <span className="font-medium text-[#111]">Outcome:</span>
                    {tester.verdict?.trim() ? (
                      <>
                        <VerdictBadge verdict={tester.verdict} />
                        <span className="whitespace-pre-wrap">
                          {parseVerdict(tester.verdict).outcome ? parseVerdict(tester.verdict).note : tester.verdict}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted">No outcome yet.</span>
                    )}
                  </div>
                  {files.length > 0 && (
                    <ul className="mt-2 divide-y divide-hairline rounded-lg border border-hairline px-3">
                      {files.map((file) => (
                        <ResultFile key={file.id} skillId={skill.id} file={file} />
                      ))}
                    </ul>
                  )}
                  {own.length > 0 && (
                    <div className="mt-3">
                      <h3 className="text-[12px] font-semibold text-muted">Comments</h3>
                      <ul className="mt-1 divide-y divide-hairline rounded-lg border border-hairline px-3">
                        {own.map((comment) => (
                          <CommentItem key={comment.id} skill={skill} comment={comment} showAuthor={false} />
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {otherTestFiles.length > 0 && (
          <div className="mt-3">
            <h3 className="text-[12px] font-semibold text-muted">Other test files</h3>
            <ul className="mt-1 divide-y divide-hairline rounded-lg border border-hairline px-3">
              {otherTestFiles.map((file) => (
                <ResultFile key={file.id} skillId={skill.id} file={file} />
              ))}
            </ul>
          </div>
        )}
      </section>

      {otherComments.length > 0 && (
        <section className="surface-card px-5 py-4">
          <h2 className="text-[13px] font-semibold">Other feedback</h2>
          <ul className="mt-2 divide-y divide-hairline">
            {otherComments.map((comment) => (
              <CommentItem key={comment.id} skill={skill} comment={comment} showAuthor />
            ))}
          </ul>
        </section>
      )}

      {readOnly ? null : attachedView ? (
        <section className="surface-card overflow-hidden">
          <SkillDocumentReview
            skill={attachedView}
            role="creator"
            busy={busy}
            layout="page"
            title="Attached test document"
            featuredId={attachedView.publication_document || undefined}
          />
        </section>
      ) : (
        <section className="surface-card px-5 py-4">
          <h2 className="text-[13px] font-semibold">Attached test document</h2>
          <p className="mt-1 text-[13px] text-muted">The creator has not attached a test document to this request.</p>
        </section>
      )}

      <section className="surface-card min-h-0 px-5 py-4">
        <h2 className="mb-3 text-[13px] font-semibold">Skill file</h2>
        <pre className="max-h-[420px] overflow-auto font-mono text-[12.5px] leading-6 whitespace-pre-wrap text-[#1f2937]">
          {skillText(skill)}
        </pre>
      </section>

      <SubSkillPackageCard entries={skill.sub_skill_package ?? []} />

      {reviewable && (
        <section className="surface-card px-5 py-4">
          <h2 className="text-[13px] font-semibold">Your decision</h2>
          <p className="mt-1 text-[12px] text-muted">Publish, reject, or archive this skill.</p>
          {summary.warnings.length > 0 && (
            <div className="mt-3 rounded-lg border border-[#f5e6c8] bg-[#fffaeb] px-3 py-2 text-[12px] leading-5 text-[#7a4b12]">
              <p className="font-semibold">Before you publish</p>
              <ul className="mt-1 list-disc pl-4">
                {summary.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
          {chosen ? (
            <div className="mt-3 grid gap-3">
              <p className="text-[13px]">
                {chosen.label} {skill.name}? {chosen.detail}
              </p>
              <div className="flex gap-2">
                <button type="button" className={DECISION_BUTTON[chosen.id]} disabled={busy} onClick={() => void decide(chosen.id)}>
                  {busy ? "Saving…" : chosen.label}
                </button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setPending(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {DECISIONS.map((decision) => (
                <button
                  key={decision.id}
                  type="button"
                  className={DECISION_BUTTON[decision.id]}
                  onClick={() => {
                    setSaved(null);
                    setPending(decision.id);
                  }}
                >
                  {decision.label}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      {!readOnly && !reviewable && can("skill.publish") && WAITING_ON_CREATOR.has(skill.status) && (
        <section className="surface-card px-5 py-4">
          <h2 className="text-[13px] font-semibold">Your decision</h2>
          <p className="mt-1 text-[13px] leading-6 text-muted">
            Not yet. The creator submits the skill for publication after MVP review, and your decision opens then.
          </p>
        </section>
      )}
    </div>
    </div>
  );
}

const WAITING_ON_CREATOR = new Set(["draft", "mvp-review", "mvp-complete"]);
