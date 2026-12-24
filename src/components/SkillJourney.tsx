"use client";

import type { ReactElement } from "react";
import type { SkillDetail } from "@/lib/client/backend";

type Step = { key: string; label: string; description: string };

const DRAFT: Step = {
  key: "draft",
  label: "Draft",
  description: "The creator shapes the skill in chat, generates test documents, then sends it to SME reviewers.",
};

const LATER: Step[] = [
  {
    key: "mvp-review",
  label: "MVP Test",
  description: "Testers generate documents, leave comments, and record their outcome.",
},
{
  key: "mvp-complete",
  label: "MVP Test Complete",
  description: "Every tester passed it. The skill is back with its creator, who submits it for Admin Review.",
},
{
  key: "needs-review",
  label: "Admin Review",
  description: "The creator submitted it. Awaiting Business Administrator approval to go live.",
},
{
  key: "published",
  label: "Approved",
  description: "Live in Skill Studio and available for document generation.",
},
];

const REVISION_COPY: Record<string, string> = {
  sme: "An SME asked for revisions. The creator revises it, then sends it to the SMEs again.",
  "business-admin": "The Business Administrator rejected it. The creator revises it and it goes through MVP Test again.",
};

const ORDER: Record<string, number> = {
  draft: 0, revision: 1, "mvp-review": 2, "mvp-complete": 3, "needs-review": 4, published: 5,
};

type State = "done" | "active" | "next" | "idle";

function getState(key: string, current: string, steps: Step[]): State {
  if (key === current) return "active";
  if ((ORDER[key] ?? 99) < (ORDER[current] ?? 0)) return "done";
  const index = steps.findIndex((step) => step.key === current);
  if (steps[index + 1]?.key === key) return "next";
  return "idle";
}

// Icons per step
const ICONS: Record<string, ReactElement> = {
  draft: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  ),
  revision: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </svg>
  ),
  "mvp-review": (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  "mvp-complete": (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
    </svg>
  ),
  "needs-review": (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />
    </svg>
  ),
  published: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  ),
};

const STATE_ICON: Record<State, { bg: string; icon: string; ring: string }> = {
  done:   { bg: "bg-[#6b38fb]", icon: "text-white", ring: "" },
  active: { bg: "bg-[#6b38fb]", icon: "text-white", ring: "ring-4 ring-[#ede9fe]" },
  next:   { bg: "bg-[#f5f0ff]", icon: "text-[#a78bfa]", ring: "" },
  idle:   { bg: "bg-[#f3f4f6]", icon: "text-[#d1d5db]", ring: "" },
};

// The Revision step is a warning, not progress: it keeps its own colours while current.
const REVISION_ICON = { bg: "bg-[#fef2f2]", icon: "text-[#ef4444]", ring: "ring-4 ring-[#fee2e2]" };

const STATE_LABEL: Record<State, string> = {
  done:   "text-[#6b38fb] font-semibold",
  active: "text-[#111827] font-semibold",
  next:   "text-[#374151] font-medium",
  idle:   "text-[#9ca3af]",
};

const STATE_DESC: Record<State, string> = {
  done:   "text-[#6b7280]",
  active: "text-[#374151]",
  next:   "text-[#6b7280]",
  idle:   "text-[#9ca3af]",
};

const STATE_CONNECTOR: Record<State, string> = {
  done:   "bg-[#6b38fb]",
  active: "bg-gradient-to-b from-[#6b38fb] to-[#e5e7eb]",
  next:   "bg-[#e5e7eb]",
  idle:   "bg-[#e5e7eb]",
};

const BADGE: Record<string, { label: string; cls: string }> = {
  active: { label: "Current", cls: "bg-[#ede9fe] text-[#6b38fb]" },
  next:   { label: "Up next", cls: "bg-[#f3f4f6] text-[#6b7280]" },
};

const ARCHIVED: Step = { key: "archived", label: "Archived", description: "Skill is inactive and no longer available." };

export function SkillJourney({ skill }: { skill: SkillDetail }) {
  // Older records may still say "rejected": a rejected skill is back in Draft for revisions.
  const returnedBy = skill.status === "rejected" ? "business-admin" : skill.returned_by ?? "";
  const rawStatus = skill.status === "rejected" || skill.status === "session" || !skill.status ? "draft" : skill.status;
  const inRevision = rawStatus === "draft" && Boolean(REVISION_COPY[returnedBy]);
  const status = inRevision ? "revision" : rawStatus;
  const archived = status === "archived";

  const revision: Step = { key: "revision", label: "Revision", description: REVISION_COPY[returnedBy] ?? "" };
  const steps = inRevision ? [DRAFT, revision, ...LATER] : [DRAFT, ...LATER];
  // Only a skill waiting on the Business Administrator is archived: every step before publishing is done.
  const mainSteps = archived ? steps.filter((step) => step.key !== "published") : steps;
  const current = archived ? "published" : status;
  const headerLabel = archived ? ARCHIVED.label : steps.find((step) => step.key === status)?.label ?? status;

  return (
    <div className="px-5 py-6">
      {/* header */}
      <div className="mb-6 flex items-center justify-between">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-muted">Skill lifecycle</p>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
            inRevision ? "bg-[#fee2e2] text-[#b91c1c]" : "bg-[#ede9fe] text-[#6b38fb]"
          }`}
        >
          {headerLabel}
        </span>
      </div>

      {/* steps */}
      <div className="flex flex-col">
        {mainSteps.map((step, i) => {
          const state = getState(step.key, current, steps);
          const isLast = i === mainSteps.length - 1 && !archived;
          const isRevision = step.key === "revision";
          const si = isRevision ? REVISION_ICON : STATE_ICON[state];
          const badge = BADGE[state];

          return (
            <div key={step.key} className="flex gap-3.5">
              {/* left spine */}
              <div className="flex flex-col items-center" style={{ width: 32 }}>
                <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${si.bg} ${si.ring} ${si.icon} transition-all`}>
                  {state === "done"
                    ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="20 6 9 17 4 12" /></svg>
                    : ICONS[step.key]
                  }
                </div>
                {!isLast && (
                  <div className={`my-1 w-px flex-1 ${STATE_CONNECTOR[state]}`} style={{ minHeight: 24 }} />
                )}
              </div>

              {/* content */}
              <div className={`pb-6 min-w-0 flex-1 ${isLast ? "pb-0" : ""}`}>
                <div className="flex items-center gap-2 mt-1.5 mb-0.5">
                  <span className={`text-[13px] leading-none ${isRevision ? "font-semibold text-[#b91c1c]" : STATE_LABEL[state]}`}>
                    {step.label}
                  </span>
                  {badge && (
                    <span
                      className={`rounded-full px-2 py-[2px] text-[10px] font-semibold leading-none ${
                        isRevision ? "bg-[#fee2e2] text-[#b91c1c]" : badge.cls
                      }`}
                    >
                      {badge.label}
                    </span>
                  )}
                </div>
                <p className={`text-[12px] leading-[1.6] mt-1 ${STATE_DESC[state]}`}>{step.description}</p>
              </div>
            </div>
          );
        })}

        {/* archived: the skill leaves the path */}
        {archived && (
          <div className="flex gap-3.5">
            <div className="flex flex-col items-center" style={{ width: 32 }}>
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#f3f4f6] text-[#4b5563] ring-4 ring-[#e5e7eb]">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                  <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </div>
            </div>
            <div className="min-w-0 flex-1 mt-1.5">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-[13px] font-semibold leading-none text-[#374151]">{ARCHIVED.label}</span>
                <span className="rounded-full bg-[#f3f4f6] px-2 py-[2px] text-[10px] font-semibold leading-none text-[#4b5563]">Current</span>
              </div>
              <p className="text-[12px] leading-[1.6] mt-1 text-[#6b7280]">{ARCHIVED.description}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
