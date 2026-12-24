"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CARD_PAGE, PagedBlock } from "@/components/PagedList";
import { PersonaLanding } from "@/components/PersonaLanding";
import { useAuth } from "@/contexts/AuthContext";
import { PAGE_COLUMN } from "@/lib/layout";
import {
  backend,
  type HomeResponse,
} from "@/lib/client/backend";

export default function HomePage() {
  const { user, canAccess, can } = useAuth();
  const [home, setHome] = useState<HomeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadHome = useCallback(() => {
    backend
      .home()
      .then((payload) => {
        setHome(payload);
        setError(null);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : String(err))
      );
  }, []);

  useEffect(() => {
    loadHome();
  }, [loadHome]);

  if (!user) return null;

  if (error) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto bg-[#f6f7f9] px-8 py-7">
        <p className="mx-auto max-w-[1040px] rounded-lg bg-[#fdecea] px-3 py-2 text-[13px] text-status-author">
          Could not load your workspace: {error}
        </p>
      </main>
    );
  }

  const landingPersona =
    home?.persona === "skills-creator" ||
    home?.persona === "document-creator" ||
    home?.persona === "business-admin" ||
    home?.persona === "administrator" ||
    home?.persona === "system-admin";

  if (!home) {
    return (
      <main className="min-h-0 flex-1 bg-[#f6f7f9]" aria-busy="true">
        <span className="sr-only">Loading workspace…</span>
      </main>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto bg-[#f6f7f9]">
        <div className={PAGE_COLUMN}>
          {!landingPersona && (
          <div className="mb-6 flex items-start justify-between gap-4">
            <div>
              <p className="eyebrow mb-1.5">{home.kicker}</p>
              <h1 className="title-mark mb-2 text-[28px] font-bold tracking-[-0.03em]">
                {home.greeting}
              </h1>
              <p className="max-w-[640px] text-[14px] leading-[1.6] text-muted">
                {home.lede}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {canAccess("docgen") && (
                <Link href="/docgen" className="btn btn-primary">
                  Open DocGen
                </Link>
              )}
              {canAccess("skills") && (
                <Link href="/skills" className="btn btn-secondary">
                  Open Skill Studio
                </Link>
              )}
            </div>
          </div>
          )}

          {landingPersona ? (
            <PersonaLanding home={home} onChanged={loadHome} />
          ) : (
            <>
          {home.stats.length > 0 && (
            <div
              className={`mb-6 grid gap-3 ${
                home.stats.length > 4 ? "grid-cols-4" : "grid-cols-3"
              }`}
            >
              {home.stats.map((stat) => (
                <Stat key={stat.key} n={stat.value} label={stat.label} />
              ))}
            </div>
          )}

          <div className="mb-4">
            <Card title="Favorites">
              <p className="text-[13px] text-muted">
                Nothing pinned yet. Star a document or skill to keep it here.
              </p>
            </Card>
          </div>

            <div className="grid grid-cols-2 gap-4">
              {home.documents && (
                <Card
                  title="Your documents"
                  footer={
                    canAccess("docgen") ? (
                      <Link href="/docgen" className="btn btn-secondary">
                        Open DocGen
                      </Link>
                    ) : null
                  }
                >
                  {home.documents.length === 0 ? (
                    <p className="text-[13px] text-muted">
                      No documents yet. Pick a published skill in DocGen to
                      generate the first draft.
                    </p>
                  ) : (
                    <PagedBlock rows={home.documents} pageSize={CARD_PAGE}>
                      {(page) => (
                        <ul>
                          {page.map((d) => (
                            <Row
                              key={d.id}
                              title={d.title}
                              meta={d.meta}
                              status={d.status}
                            />
                          ))}
                        </ul>
                      )}
                    </PagedBlock>
                  )}
                </Card>
              )}

              {home.skills && (
                <Card
                  title="Your skills"
                  footer={
                    can("skill.create") ? (
                      <Link href="/skills/new" className="btn btn-primary">
                        New Skill
                      </Link>
                    ) : null
                  }
                >
                  {home.skills.length === 0 ? (
                    <p className="text-[13px] text-muted">
                      No skills yet. Describe one in a prompt - the .md file is
                      the artifact DocGen executes.
                    </p>
                  ) : (
                    <PagedBlock rows={home.skills} pageSize={CARD_PAGE}>
                      {(page) => (
                        <ul>
                          {page.map((s) => (
                            <Row
                              key={s.id}
                              title={s.name}
                              meta={s.meta}
                              status={s.blocked ? "blocked" : s.status}
                            />
                          ))}
                        </ul>
                      )}
                    </PagedBlock>
                  )}
                </Card>
              )}

              {can("docgen.create") && (
                <Card title="Start here">
                  <p className="mb-3 text-[13px] text-muted">
                    Only published skills appear in the picker. If the list is
                    empty, a Skills Creator still needs to publish a .md file.
                  </p>
                  <Link href="/docgen/new" className="btn btn-primary">
                    Create a Document
                  </Link>
                </Card>
              )}

              {can("skill.create") && (
                <Card title="Authoring path">
                  <ol className="list-decimal pl-5 text-[13px] leading-[1.7] text-ink">
                    <li>Describe the skill in a prompt</li>
                    <li>Review the generated .md file</li>
                    <li>Publish - it appears in DocGen for Document Creators</li>
                  </ol>
                </Card>
              )}
            </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function Row({
  title,
  meta,
  status,
}: {
  title: string;
  meta: string;
  status: string;
}) {
  return (
    <li className="flex items-center justify-between gap-3 border-t border-hairline py-2.5 text-[13px] first:border-t-0">
      <div className="min-w-0">
        <div className="truncate font-medium">{title}</div>
        <div className="truncate text-[11px] text-faint">{meta}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="rounded-full bg-[#f0f1f3] px-2 py-0.5 font-mono text-[10px] uppercase text-muted">
          {status}
        </span>
      </div>
    </li>
  );
}

function Card({
  title,
  footer,
  children,
}: {
  title: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="surface-card px-5 py-4">
      <h2 className="card-title mb-3">{title}</h2>
      {children}
      {footer && <div className="mt-4 flex gap-2">{footer}</div>}
    </section>
  );
}

function Stat({ n, label }: { n: number | string; label: string }) {
  return (
    <div className="surface-card px-4 py-3">
      <div className="stat-n">{n}</div>
      <div className="mt-1 text-[13px] text-muted">{label}</div>
    </div>
  );
}
