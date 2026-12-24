"use client";

import Link from "next/link";
import { BusinessAdminHome } from "@/components/BusinessAdminHome";
import type { HomeResponse } from "@/lib/client/backend";

// Design preview for the persona the backend cannot mint a session for yet.
// Delete this route once `business-admin` exists in the RBAC table and
// GET /api/home returns a business-admin branch.
const SAMPLE: HomeResponse = {
  persona: "business-admin",
  role: "Business Admin",
  name: "Amina Bello",
  initials: "AB",
  kicker: "Publishing review",
  greeting: "Good morning, Amina",
  lede: "Three skills are waiting on a publishing decision. Approving one creates an immutable revision that Doc Authors can generate from.",
  allowed_pages: ["home", "skills", "publishing", "knowledge"],
  allowed_actions: [
    "skill.publish",
    "skill.reject",
    "skill.unpublish",
    "suite.view",
    "kl.query",
  ],
  stats: [
    { key: "pending", label: "Awaiting your review", value: 3 },
    { key: "published", label: "Published this month", value: 12 },
    { key: "rejected", label: "Sent back to authors", value: 2 },
  ],
  documents: null,
  skills: null,
  users: null,
  recent_activity: null,
  top_skills_usage: null,
  test_suite: null,
  ops_metrics: null,
  favorites: [],
  publish_queue: [
    {
      id: "skl-4417",
      name: "Clinical Study Report — Oncology",
      meta: "Submitted by Maya Patel · v1.3 · suite passed",
      status: "submitted",
      blocked: false,
    },
    {
      id: "skl-4402",
      name: "Investigator Brochure Summary",
      meta: "Submitted by Maya Patel · v2.0 · suite passed",
      status: "submitted",
      blocked: false,
    },
    {
      id: "skl-4388",
      name: "Regulatory Response Letter",
      meta: "Submitted by James Okonkwo · v1.0 · suite not run",
      status: "submitted",
      blocked: true,
    },
  ],
  recent_decisions: [
    {
      at: "21 Sep 2026, 16:40",
      who: "Amina Bello",
      text: "Published Patient Narrative Generator v1.4",
    },
    {
      at: "19 Sep 2026, 11:02",
      who: "Amina Bello",
      text: "Rejected Safety Summary v0.9 — evidence bindings incomplete",
    },
    {
      at: "17 Sep 2026, 09:15",
      who: "Amina Bello",
      text: "Unpublished Dosing Rationale v1.1 — superseded",
    },
  ],
};

export default function BusinessAdminPreviewPage() {
  return (
    <div className="min-h-screen bg-[#f6f7f9]">
      <div className="border-b border-[#fcd34d] bg-[#fffbeb] px-6 py-3">
        <div className="mx-auto flex max-w-[1040px] flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] leading-[1.5] text-[#92400e]">
            <strong>Design preview.</strong> Sample data. Business Admin cannot
            sign in until the backend adds the <code>business-admin</code>{" "}
            persona and a <code>GET /api/home</code> branch for it.
          </p>
          <Link
            href="/login"
            className="shrink-0 rounded-md border border-[#fcd34d] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#92400e]"
          >
            Back to Sign-In
          </Link>
        </div>
      </div>

      <main className="mx-auto max-w-[1040px] px-8 pt-7 pb-16">
        <p className="eyebrow mb-1.5">{SAMPLE.kicker}</p>
        <h1 className="title-mark mb-2 text-[28px] font-bold tracking-[-0.03em]">
          {SAMPLE.greeting}
        </h1>
        <p className="mb-6 max-w-[640px] text-[14px] leading-[1.6] text-muted">
          {SAMPLE.lede}
        </p>

        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          {SAMPLE.stats.map((stat) => (
            <div key={stat.key} className="surface-card px-4 py-3">
              <div className="stat-n">{stat.value}</div>
              <div className="mt-1 text-[13px] text-muted">{stat.label}</div>
            </div>
          ))}
        </div>

        <BusinessAdminHome home={SAMPLE} />
      </main>
    </div>
  );
}
