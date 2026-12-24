"use client";

import type { ReactNode } from "react";
import { CARD_PAGE, PagedBlock } from "@/components/PagedList";
import type { HomeResponse } from "@/lib/client/backend";

// Business Admin landing. Queue data comes from GET /home once the backend
// adds publish_queue / recent_decisions. Until then this is the mock layout.
export function BusinessAdminHome({ home }: { home: HomeResponse }) {
  const queue = home.publish_queue ?? [];
  const decisions = home.recent_decisions ?? [];

  return (
    <>
      <p className="persona-scope">
        <strong>Your workspace</strong>
        Review skills submitted for publishing. You approve, reject, or
        unpublish. You do not author skills or documents.
      </p>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card
          title="Pending publish queue"
          meta="Submitted by Skills Creators · waiting on your decision"
        >
          {queue.length === 0 ? (
            <p className="text-[13px] text-muted">
              No skills waiting for review. When the backend ships{" "}
              <code>publish_queue</code> on <code>GET /home</code> (or{" "}
              <code>GET /api/skills?status=submitted</code>), they appear here.
            </p>
          ) : (
            <PagedBlock rows={queue} pageSize={CARD_PAGE} barClassName="px-0">
              {(page) => (
                <ul>
                  {page.map((s) => (
                    <li
                      key={s.id}
                      className="flex items-center justify-between border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium">{s.name}</div>
                        <div className="truncate font-mono text-[11px] text-faint">
                          {s.meta}
                        </div>
                      </div>
                      <span className="rounded-full bg-[#fff7ed] px-2 py-0.5 font-mono text-[10px] uppercase text-[#9a3412]">
                        {s.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </Card>

        <Card title="Recent decisions" meta="Publish, reject, and unpublish">
          {decisions.length === 0 ? (
            <p className="text-[13px] text-muted">
              No decisions yet. This list is the audit strip for this persona.
            </p>
          ) : (
            <PagedBlock rows={decisions} pageSize={CARD_PAGE} barClassName="px-0">
              {(page) => (
                <ul>
                  {page.map((a, i) => (
                    <li
                      key={`${a.at}-${i}`}
                      className="border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                    >
                      <div>{a.text}</div>
                      <div className="text-[11px] text-faint">
                        {a.who} · {a.at}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </Card>
      </div>
    </>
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
