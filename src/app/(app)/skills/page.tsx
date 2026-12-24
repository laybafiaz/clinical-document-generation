"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { LIST_PAGE, PagedBlock } from "@/components/PagedList";
import { AppAlert } from "@/components/AppAlert";
import { FavoriteStar, useFavorites } from "@/components/Favorites";
import { backend, type BackendSkillSummary, type SkillSessionSummary } from "@/lib/client/backend";
import { noticeFromError, type AppNotice } from "@/lib/client/errors";
import { useAuth } from "@/contexts/AuthContext";
import { PAGE_COLUMN } from "@/lib/layout";

function sessionWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function SkillsPage() {
  const { user } = useAuth();
  const libraryOnly = user?.persona === "document-creator";
  const creator = user?.persona === "skills-creator";
  const reviewer = user?.persona === "business-admin";
  const [library, setLibrary] = useState<BackendSkillSummary[]>([]);
  const [sessions, setSessions] = useState<SkillSessionSummary[] | null>(null);
  const [notice, setNotice] = useState<AppNotice | null>(null);
  const favorites = useFavorites();

  useEffect(() => {
    backend
      .listSkills()
      .then(setLibrary)
      .catch((err) => setNotice(noticeFromError(err, "page")));
  }, []);

  useEffect(() => {
    if (!creator) return;
    backend
      .listSkillSessions()
      .then(setSessions)
      .catch((err) => setNotice(noticeFromError(err, "page")));
  }, [creator]);

  const activity = new Map((sessions ?? []).map((session) => [session.skill_id, session]));
  // Document Authors and Business Administrators see published skills only; a
  // Business Administrator also gets the publish requests waiting on them, first.
  const rows = libraryOnly || reviewer
    ? library.filter((skill) => skill.status === "published")
    : creator
      ? [...library].sort((a, b) =>
          (activity.get(b.id)?.last_active_at ?? "").localeCompare(activity.get(a.id)?.last_active_at ?? "")
        )
      : library;
  const requests = reviewer ? library.filter((skill) => skill.status === "needs-review") : [];

  function rowMeta(skill: BackendSkillSummary): string {
    const session = activity.get(skill.id);
    if (!creator || !session) return skill.meta;
    return `${session.summary || "New skill session"} · ${sessionWhen(session.last_active_at)}`;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto bg-[#f6f7f9]">
        <div className={PAGE_COLUMN}>
          <p className="eyebrow mb-1.5">
            {libraryOnly ? "Document Author" : creator ? "Skills Creator" : reviewer ? "Business Administrator" : "Skills"}
          </p>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="title-mark text-[28px] font-bold tracking-[-0.03em]">
                Skill Studio
              </h1>
              <p className="mt-2 mb-8 max-w-[560px] text-[14px] leading-[1.55] text-muted">
                {libraryOnly
                  ? "Published skills you can use to create a document."
                  : creator
                    ? "Start a new skill, or open a draft to pick up where you left off."
                    : reviewer
                      ? "Skills waiting on your publishing decision, then every published skill."
                      : "Skills from the workspace, with the same statuses as the home page."}
              </p>
            </div>
            {creator && (
              <Link href="/skills/new" className="btn btn-primary mb-8">
                Create New Skill
              </Link>
            )}
          </div>
          {notice && (
            <div className="mb-4">
              <AppAlert notice={notice} onDismiss={() => setNotice(null)} />
            </div>
          )}
          {reviewer && (
            <section className="surface-card mb-6">
              <div className="px-5 py-3 text-[12px] font-medium uppercase tracking-[0.04em] text-faint">
                Publish requests
              </div>
              {requests.length === 0 ? (
                <p className="border-t border-hairline px-5 py-4 text-[13px] text-muted">
                  No skills are waiting on a publishing decision.
                </p>
              ) : (
                <PagedBlock rows={requests} pageSize={LIST_PAGE} barClassName="border-t border-hairline px-5 py-2">
                  {(page) => (
                    <ul>
                      {page.map((skill) => (
                        <li key={skill.id} className="flex items-center justify-between gap-3 border-t border-hairline px-5 py-3 text-[13px]">
                          <Link href={`/skills/${skill.id}`} className="min-w-0 text-ink no-underline hover:text-[#6b38fb]">
                            <div className="truncate font-medium">{skill.name}</div>
                            <div className="truncate text-[11px] text-faint">{skill.meta}</div>
                          </Link>
                          <Link href={`/skills/${skill.id}`} className="btn btn-secondary shrink-0">
                            Review &amp; Publish
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </PagedBlock>
              )}
            </section>
          )}
          <section className="surface-card">
            {(creator || reviewer) && (
              <div className="px-5 py-3 text-[12px] font-medium uppercase tracking-[0.04em] text-faint">
                {reviewer ? "Published skills" : "Your skills"}
              </div>
            )}
            {rows.length === 0 ? (
              <p className="px-5 py-4 text-[13px] text-muted">{reviewer || libraryOnly ? "No published skills yet." : creator ? "No skills yet. Create a new skill to start one." : "No skills yet."}</p>
            ) : (
              <PagedBlock rows={rows} pageSize={LIST_PAGE} barClassName="border-t border-hairline px-5 py-2">
                {(page) => (
                  <ul>
                    {page.map((skill) => (
                      <li key={skill.id} className="flex items-center border-t border-hairline pr-3 first:border-t-0 hover:bg-[#f6f7f9]">
                        <Link
                          href={`/skills/${skill.id}`}
                          className="flex min-w-0 flex-1 items-center justify-between gap-3 px-5 py-3 text-[13px] text-ink no-underline"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium">{skill.name}</div>
                            <div className="truncate text-[11px] text-faint">{rowMeta(skill)}</div>
                          </div>
                          <span className="rounded-full bg-[#f3eeff] px-2 py-0.5 font-mono text-[10px] uppercase text-[#6b38fb]">
                            {skill.status}
                          </span>
                        </Link>
                        <FavoriteStar
                          on={favorites.has("skill", skill.id)}
                          name={skill.name}
                          busy={favorites.busy}
                          onToggle={() => void favorites.toggle("skill", skill.id)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </PagedBlock>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
