"use client";

import { useEffect, useMemo, useState } from "react";
import { PagedBlock } from "@/components/SkillDocumentReview";
import { backend, type SkillDetail } from "@/lib/client/backend";

type Person = { email: string; name: string; role: string };

/** Choose SME reviewers for a skill and send it. The whole roster shows at once; typing filters it. */
export function ReviewerPicker({
  skillId,
  skill: given,
  currentEmail,
  onClose,
  onShared,
}: {
  skillId: string;
  skill?: SkillDetail | null;
  currentEmail?: string;
  onClose: () => void;
  onShared: (skill: SkillDetail) => void;
}) {
  const [skill, setSkill] = useState<SkillDetail | null>(given ?? null);
  const [roster, setRoster] = useState<Person[] | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const detail = given ? Promise.resolve(given) : backend.getSkill(skillId);
    Promise.all([detail, backend.searchUsers("")])
      .then(([row, people]) => {
        if (!alive) return;
        setSkill(row);
        setRoster([...people].sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch((err) => {
        if (!alive) return;
        setRoster([]);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [skillId, given]);

  // From Draft (first send, or after revisions) it is a new round: the previous SMEs can be picked again.
  const testers = useMemo(
    () => (skill && (skill.status === "draft" || skill.status === "rejected") ? [] : skill?.testers ?? []),
    [skill]
  );
  const adding = testers.length > 0;
  const needle = query.trim().toLowerCase();

  const people = useMemo(() => {
    const taken = new Set(testers.map((item) => item.email.toLowerCase()));
    const me = (currentEmail ?? "").toLowerCase();
    return (roster ?? []).filter((person) => {
      const email = person.email.toLowerCase();
      if (email === me || taken.has(email)) return false;
      return !needle || `${person.name} ${person.email} ${person.role}`.toLowerCase().includes(needle);
    });
  }, [roster, testers, currentEmail, needle]);

  function close() {
    if (!busy) onClose();
  }

  async function send() {
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      onShared(await backend.shareSkill(skillId, chosen));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function emptyMessage(): string {
    if (roster === null) return "Loading people…";
    if (needle) {
      const assigned = testers.filter((item) => `${item.name} ${item.email}`.toLowerCase().includes(needle));
      if (assigned.length) return assigned.map((item) => `${item.name} is already assigned.`).join(" ");
      return "No one matches that search.";
    }
    return "Everyone who can review this skill is already assigned.";
  }

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="modal h-[min(80vh,640px)] max-h-[80vh] max-w-[520px] overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reviewer-picker-title"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-hairline px-6 py-4">
          <div className="min-w-0">
            <p className="eyebrow">{adding ? "SME testers" : "Review"}</p>
            <h2 id="reviewer-picker-title" className="mt-1 text-[18px] font-semibold tracking-[-0.02em] text-[#111]">
              {adding ? "Add a tester" : "Send for MVP Test"}
            </h2>
            <p className="mt-1 text-[12px] leading-5 text-muted">
              {adding
                ? "Each person you add can open this skill and test it."
                : `Choose who should review${skill?.name ? ` ${skill.name}` : " this skill"}.`}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={close}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-hairline text-[#3f3f46] hover:bg-[#f4f4f5] disabled:opacity-50"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {adding && (
            <div className="shrink-0 border-b border-hairline px-6 py-3">
              <p className="text-[11px] font-medium uppercase tracking-[0.04em] text-muted">Already assigned</p>
              <div className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
                {testers.map((item) => (
                  <span key={item.email} className="rounded-full bg-[#f4f4f5] px-2.5 py-1 text-[11px] font-medium text-[#3f3f46]">
                    {item.name} · {item.status === "complete" ? "Complete" : "Assigned"}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="shrink-0 px-6 pt-4">
            <label className="grid gap-1 text-[12px] font-medium text-muted">
              <span className="flex items-center justify-between">
                Search
                {roster !== null && people.length > 0 && (
                  <span className="font-normal text-faint">
                    {people.length} {people.length === 1 ? "person" : "people"}
                    {chosen.length > 0 ? ` · ${chosen.length} selected` : ""}
                  </span>
                )}
              </span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter by name, email or role"
                aria-label="Filter reviewers"
                autoFocus
                className="rounded-xl border border-[#e5e7eb] bg-white px-3 py-2 text-[13px] font-normal text-[#111] outline-none placeholder:text-[#a1a1aa] focus:border-[#c4b5fd]"
              />
            </label>
          </div>
          <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden px-3 pb-1">
            {people.length === 0 ? (
              <p className="min-h-0 flex-1 overflow-y-auto px-3 py-6 text-[13px] leading-6 text-muted">{emptyMessage()}</p>
            ) : (
              <PagedBlock key={needle} rows={people} pageSize={5} fill>
                {(rows) => (
                  <ul className="grid gap-1 px-3">
                    {rows.map((person) => {
                      const selected = chosen.includes(person.email);
                      return (
                        <li key={person.email}>
                          <label
                            className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 ${selected ? "border-[#ddd6fe] bg-[#f6f3ff]" : "border-transparent bg-white hover:border-[#e5e7eb]"}`}
                          >
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() =>
                                setChosen((current) =>
                                  selected ? current.filter((email) => email !== person.email) : [...current, person.email]
                                )
                              }
                              className="h-4 w-4 accent-[#6b38fb]"
                            />
                            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#f6f3ff] text-[11px] font-semibold text-[#5b21b6]">
                              {person.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("") || "SME"}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-[13px] font-medium text-[#111]">{person.name}</span>
                              <span className="block truncate text-[12px] text-[#6b7280]">{person.role}</span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </PagedBlock>
            )}
          </div>
        </div>
        {error && <p className="shrink-0 px-6 pb-2 text-[13px] text-[#9a3d3a]">{error}</p>}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-hairline px-6 py-3">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || chosen.length === 0} onClick={() => void send()}>
            {busy
              ? "Sending…"
              : adding
                ? chosen.length === 0
                  ? "Add Tester"
                  : `Add ${chosen.length} Tester${chosen.length === 1 ? "" : "s"}`
                : chosen.length === 0
                  ? "Send for MVP Test"
                  : `Send to ${chosen.length} Reviewer${chosen.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
