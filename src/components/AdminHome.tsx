"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { CARD_PAGE, PagedBlock } from "@/components/PagedList";
import { useAuth } from "@/contexts/AuthContext";
import type { HomeResponse } from "@/lib/client/backend";
import { formatClock } from "@/components/notifications";

// Administrator landing panels. Everything here comes from the administrator
// branch of GET /home - registry, roster, usage, Test Suite, and ops metrics.
export function AdminHome({ home }: { home: HomeResponse }) {
  const { user } = useAuth();
  const skills = home.skills ?? [];
  const users = home.users ?? [];
  const usage = home.top_skills_usage ?? [];
  const activity = home.recent_activity ?? [];
  const suite = home.test_suite;
  const ops = home.ops_metrics ?? {};

  return (
    <>
      <p className="persona-scope">
        <strong>Your workspace</strong>
        Platform visibility: skill registry, DocGen usage, and people. You run
        the operating view. You do not author content.
      </p>

      <div className="mb-4 grid grid-cols-2 gap-4">
        <Card title="Top skills in DocGen" meta="Documents started per published orchestrator">
          {usage.length === 0 ? (
            <p className="text-[13px] text-muted">
              No documents linked to skills yet. Document Creators start
              documents from published skills.
            </p>
          ) : (
            <PagedBlock rows={usage} pageSize={CARD_PAGE} barClassName="px-0">
              {(page) => (
                <ul>
                  {page.map((u) => (
                    <li
                      key={u.skill_id}
                      className="flex items-center justify-between border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                    >
                      <div>
                        <div className="font-medium">{u.name}</div>
                        <div className="font-mono text-[11px] text-faint">
                          {u.approved_count} approved
                        </div>
                      </div>
                      <span className="rounded-full bg-[#f3eeff] px-2 py-0.5 font-mono text-[11px] text-[#6b38fb]">
                        {u.doc_count}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </Card>

        <Card title="Users" meta="Workspace accounts · live session state">
          <PagedBlock rows={users} pageSize={CARD_PAGE} barClassName="px-0">
            {(page) => (
              <ul>
                {page.map((u) => {
                  const isSelf = u.email === user?.email;
                  return (
                    <li
                      key={u.email}
                      className="flex items-center justify-between border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                    >
                      <div>
                        <div className="font-medium">{u.name}</div>
                        <div className="text-[12px] text-muted">
                          {u.role} · {u.skill_count} skills · {u.doc_count} docs
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${
                          u.is_online
                            ? "bg-[#e7f6ec] text-[#027a48]"
                            : "bg-[#f0f1f3] text-muted"
                        }`}
                      >
                        {isSelf ? "You" : u.is_online ? "Online" : "Offline"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </PagedBlock>
        </Card>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-4">
        <Card title="Recent activity" meta="Document audit trail and Test Suite runs">
          {activity.length === 0 ? (
            <p className="text-[13px] text-muted">No activity recorded yet.</p>
          ) : (
            <ul>
              {activity.map((a, i) => (
                <li
                  key={`${a.at}-${i}`}
                  className="border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                >
                  <div>{a.text}</div>
                  <div className="text-[11px] text-faint">
                    {[a.who, formatClock(a.at_iso, a.at)].filter(Boolean).join(" · ")}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Test Suite & ops" meta="Skill gating and platform telemetry">
          {suite && (
            <div className="mb-3 flex gap-2 text-[12px]">
              <Pill label="Runs" value={suite.skills_with_run} />
              <Pill label="Allowed" value={suite.allowed} />
              <Pill label="Disallowed" value={suite.disallowed} />
            </div>
          )}
          <ul>
            {Object.entries(ops).map(([key, value]) => (
              <li
                key={key}
                className="flex items-center justify-between border-t border-hairline py-2 text-[13px] first:border-t-0"
              >
                <span className="text-muted">{key.replace(/_/g, " ")}</span>
                <span className="font-mono text-[12px]">{value}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card
        title="Skill registry"
        meta="Published skills are the only ones Document Creators can start documents from."
      >
        {skills.length === 0 ? (
          <p className="text-[13px] text-muted">
            Registry is empty. A Skills Creator authors a skill in Skill Studio and publishes it -
            then it appears here and in DocGen.
          </p>
        ) : (
          <ul>
            {skills.map((s) => (
              <li
                key={s.id}
                className="flex items-center justify-between gap-3 border-t border-hairline py-3 first:border-t-0"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium">{s.name}</div>
                  <div className="font-mono text-[11px] text-faint">
                    {s.id} · {s.meta}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {s.blocked && (
                    <span className="rounded-full bg-[#fdecea] px-2 py-0.5 font-mono text-[10px] uppercase text-status-author">
                      suite blocked
                    </span>
                  )}
                  <span className="rounded-full bg-[#f3eeff] px-2 py-0.5 font-mono text-[10px] uppercase text-[#6b38fb]">
                    {s.status}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex gap-2">
          <Link href="/skills" className="btn btn-secondary">
            Open Skill Studio
          </Link>
          <Link href="/docgen" className="btn btn-primary">
            View Documents
          </Link>
        </div>
      </Card>
    </>
  );
}

function Pill({ label, value }: { label: string; value: number }) {
  return (
    <span className="rounded-full bg-[#f0f1f3] px-2.5 py-1 font-mono text-[11px] text-muted">
      {label} {value}
    </span>
  );
}

function Card({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children: ReactNode;
}) {
  return (
    <section className="surface-card px-5 py-4">
      <h2 className="card-title">{title}</h2>
      {meta && <p className="mb-3 mt-1 text-[12px] text-muted">{meta}</p>}
      {children}
    </section>
  );
}
