"use client";
import { useKnowledge } from "./knowledge/KnowledgeProvider";
import { Popover } from "./ui/Popover";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import { sourceTitle } from "@/shared/knowledge/v2/model";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams, useRouter } from "next/navigation";
import { CARD_PAGE, PageBar } from "@/components/PagedList";
import { useAuth } from "@/contexts/AuthContext";
import { backend, type BackendDocumentSummary, type BackendSkillSummary } from "@/lib/client/backend";
import { skillStatusLabel } from "@/lib/skillOptimize";
import { fallbackHref } from "@/lib/workspaceSearch";

type Hit = {
  href: string;
  title: string;
  meta: string;
  kind: "skill" | "document";
};

function PlatformWorkspaceSearch() {
  const { user, canAccess } = useAuth();
  const router = useRouter();
  const boxRef = useRef<HTMLFormElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [skills, setSkills] = useState<BackendSkillSummary[]>([]);
  const [docs, setDocs] = useState<BackendDocumentSummary[]>([]);

  const canSkills = canAccess("skills");
  const canDocs = canAccess("docgen");
  const signedIn = Boolean(user);

  useEffect(() => {
    if (canSkills) {
      backend
        .listSkills()
        .then(setSkills)
        .catch(() => undefined);
    }
    if (canDocs) {
      backend
        .listDocuments()
        .then(setDocs)
        .catch(() => undefined);
    }
  }, [canSkills, canDocs]);

  useEffect(() => {
    function onPointer(e: PointerEvent) {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, []);

  const hits = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (needle.length < 1) return [];
    const rows: Hit[] = [];
    if (canSkills) {
      for (const s of skills) {
        const status = skillStatusLabel(s.status);
        const hay = `${s.name} ${s.id} ${s.status} ${status}`.toLowerCase();
        if (!hay.includes(needle)) continue;
        rows.push({
          href: `/skills/${encodeURIComponent(s.id)}`,
          title: s.name,
          meta: [s.meta, status].filter(Boolean).join(" · "),
          kind: "skill",
        });
      }
    }
    if (canDocs) {
      for (const d of docs) {
        const hay = `${d.title} ${d.id} ${d.skill_id} ${d.status}`.toLowerCase();
        if (!hay.includes(needle)) continue;
        rows.push({
          href: `/docgen/${d.id}`,
          title: d.title,
          meta: d.meta,
          kind: "document",
        });
      }
    }
    return rows;
  }, [q, skills, docs, canSkills, canDocs]);

  function go(href: string) {
    setOpen(false);
    router.push(href);
  }

  function submit() {
    const trimmed = q.trim();
    if (!trimmed) return;
    const chosen = hits[Math.min(active, Math.max(hits.length - 1, 0))];
    if (chosen) {
      go(chosen.href);
      return;
    }
    go(fallbackHref(trimmed, { signedIn, canSkills, canDocs }));
  }

  const pageSize = CARD_PAGE;
  const safeActive = hits.length === 0 ? 0 : Math.min(active, hits.length - 1);
  const page = Math.floor(safeActive / pageSize);
  const start = page * pageSize;
  const pageRows = hits.slice(start, start + pageSize);
  const pageCount = Math.max(1, Math.ceil(hits.length / pageSize));

  const [expanded, setExpanded] = useState(false);

  return (
    <form
      ref={boxRef}
      className={`search-box lg:flex-1${expanded ? " search-box--expanded" : ""}`}
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {/* icon — clickable on small screens to expand the bar */}
      <button
        type="button"
        aria-label="Search"
        className="shrink-0 text-muted lg:pointer-events-none"
        onClick={() => {
          setExpanded(true);
          setTimeout(() => document.getElementById("docforge-search")?.focus(), 0);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      </button>
      <label className="sr-only" htmlFor="docforge-search">
        Search DocGen
      </label>
      <input
        id="docforge-search"
        value={q}
        autoComplete="off"
        placeholder="Search DocGen and skills"
        onFocus={() => {
          setOpen(true);
          setExpanded(true);
        }}
        onBlur={() => {
          if (!q) setExpanded(false);
        }}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, Math.max(hits.length - 1, 0)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Escape") {
            setQ("");
            setActive(0);
            setOpen(false);
          } else if (e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
      />
      {open && q.trim() && (
        <div className="search-menu" role="listbox" aria-label="Search results">
          {hits.length === 0 ? (
            <p className="search-empty">
              No matches. Press Enter to open{" "}
              {(() => {
                const dest = fallbackHref(q, { signedIn, canSkills, canDocs });
                if (dest.startsWith("/login")) return "the sign-in screen for that area";
                if (dest.startsWith("/skills")) return "Skill Studio";
                if (dest === "/") return "Home";
                return "DocGen";
              })()}
              .
            </p>
          ) : (
            <>
              {pageRows.map((hit, i) => {
                const index = start + i;
                const selected = index === safeActive;
                return (
                  <button
                    key={hit.href}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`search-hit${selected ? " is-active" : ""}`}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => go(hit.href)}
                  >
                    <span className="search-kind">{hit.kind}</span>
                    <span>
                      <strong>{hit.title}</strong>
                      <span>{hit.meta}</span>
                    </span>
                  </button>
                );
              })}
              <PageBar
                start={start}
                end={Math.min(start + pageSize, hits.length)}
                total={hits.length}
                pageCount={pageCount}
                current={page}
                onPage={(next) => setActive(next * pageSize)}
                className="px-3"
              />
            </>
          )}
        </div>
      )}
    </form>
  );
}

function SourceWorkspaceSearch() {
  const { documents } = useKnowledge(),
    router = useRouter(),
    query = useSearchParams();
  const [q, setQ] = useState(""),
    [open, setOpen] = useState(false),
    [active, setActive] = useState(-1);
  const anchor = useRef<HTMLFormElement>(null),
    input = useRef<HTMLInputElement>(null);
  const hits = documents
    .filter((d) => `${d.source_id || ""} ${d.title || ""}`.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 5);
  const passages = () => {
    const next = new URLSearchParams(query.toString());
    next.set("q", q);
    return `/knowledge/sources/search?${next}`;
  };
  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  const submit = () => {
    if (q.trim())
      go(
        active >= 0 && active < hits.length
          ? sourceDocumentHref({ docId: hits[active].doc_id, page: 1 }, new URLSearchParams(query.toString()))
          : passages(),
      );
  };
  return (
    <form
      ref={anchor}
      className="search-box"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="sr-only" htmlFor="source-search">
        Search sources
      </label>
      <input
        id="source-search"
        ref={input}
        placeholder="Search sources and passages"
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((v) => Math.min(hits.length, v + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((v) => Math.max(-1, v - 1));
          } else if (e.key === "Escape") {
            setOpen(false);
            input.current?.focus();
          }
        }}
      />
      <Popover
        open={open && Boolean(q.trim())}
        anchorRef={anchor}
        initialFocus={false}
        role="listbox"
        label="Source suggestions"
        onClose={() => setOpen(false)}
      >
        {hits.map((d, i) => (
          <button
            type="button"
            role="option"
            aria-selected={active === i}
            key={d.doc_id}
            onClick={() => go(sourceDocumentHref({ docId: d.doc_id, page: 1 }, new URLSearchParams(query.toString())))}
          >
            {sourceTitle(d)}
            <small>{d.source_id}</small>
          </button>
        ))}
        <button type="button" role="option" aria-selected={active === hits.length} onClick={() => go(passages())}>
          Search passages for “{q}”
        </button>
      </Popover>
    </form>
  );
}
export function WorkspaceSearch() {
  const path = usePathname();
  return path.startsWith("/knowledge/sources") || path.startsWith("/knowledge/quality/review") ? (
    <SourceWorkspaceSearch />
  ) : (
    <PlatformWorkspaceSearch />
  );
}
