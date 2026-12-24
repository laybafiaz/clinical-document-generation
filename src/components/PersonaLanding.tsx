"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { CARD_PAGE, PagedBlock } from "@/components/PagedList";
import { ReviewerPicker } from "@/components/ReviewerPicker";
import { PublicationRequest } from "@/components/PublicationRequest";
import { HoverHint } from "@/components/HoverHint";
import { LibrarySourcePicker } from "@/components/LibrarySourcePicker";
import { formatClock } from "@/components/notifications";
import { FavoriteStar, FavoritesCard, useFavorites } from "@/components/Favorites";
import { toast } from "@/lib/client/toast";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/contexts/AuthContext";
import {
  backend,
  type BackendDocumentSummary,
  type BackendSkillSummary,
  type BackendUserSummary,
  type HomeResponse,
  type SkillDetail,
  DOCUMENTS_UNAVAILABLE,
} from "@/lib/client/backend";

const PERSONA_OPTIONS = [
  { id: "document-creator", label: "Document Author" },
  { id: "skills-creator", label: "Skills Creator" },
  { id: "business-admin", label: "Business Administrator" },
  { id: "administrator", label: "System Administrator" },
] as const;

type Tile = {
  key: string;
  label: string;
  count: number;
};

export function PersonaLanding({
  home,
  onChanged,
}: {
  home: HomeResponse;
  onChanged: () => void;
}) {
  const { user: signedIn, can, canAccess } = useAuth();
  const router = useRouter();
  const skills = useMemo(() => home.skills ?? [], [home.skills]);
  const documents = useMemo(() => home.documents ?? [], [home.documents]);
  const users = useMemo(() => home.users ?? [], [home.users]);
  const usage = home.top_skills_usage ?? [];
  const activity = home.recent_activity ?? [];
  const favorites = useFavorites(home.favorites);
  const skillStar = (skill: BackendSkillSummary) => (
    <FavoriteStar on={favorites.has("skill", skill.id)} name={skill.name} busy={favorites.busy} onToggle={() => void favorites.toggle("skill", skill.id)} />
  );

  const tiles = tilesFor(home.persona, skills, documents, users, usage.length, activity.length);
  const [selected, setSelected] = useState(
    () => tiles.find((tile) => tile.key !== "pending-users" || tile.count > 0)?.key ?? tiles[0]?.key ?? ""
  );
  const [query, setQuery] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestActive, setSuggestActive] = useState(0);
  const searchRef = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<null | "add" | "deactivate">(null);
  const [pendingDeactivate, setPendingDeactivate] = useState<BackendUserSummary | null>(null);
  const [deactivateQuery, setDeactivateQuery] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ name: "", email: "", persona: "document-creator" });
  const [creatorDialog, setCreatorDialog] = useState<null | "create" | "search" | "submit">(null);
  const [testTasks, setTestTasks] = useState<SkillDetail[]>([]);
  const [creatorQuery, setCreatorQuery] = useState("");
  const [suggestResult, setSuggestResult] = useState<{ query: string; rows: BackendSkillSummary[] }>({ query: "", rows: [] });
  const [publishedSkills, setPublishedSkills] = useState<BackendSkillSummary[]>([]);
  const [submitSkill, setSubmitSkill] = useState<BackendSkillSummary | null>(null);
  const [publishSkill, setPublishSkill] = useState<BackendSkillSummary | null>(null);
  const [authorDialog, setAuthorDialog] = useState<null | "create" | "skills" | "documents">(null);
  const [authorQuery, setAuthorQuery] = useState("");
  const [docTitle, setDocTitle] = useState("");
  const [docSkillId, setDocSkillId] = useState("");
  const [docSourceIds, setDocSourceIds] = useState<string[]>([]);
  const documentHits = useMemo(() => {
    const needle = authorQuery.trim().toLowerCase();
    return documents.filter((doc) => {
      if (!needle) return true;
      return `${doc.title} ${doc.meta} ${doc.status}`.toLowerCase().includes(needle);
    });
  }, [documents, authorQuery]);

  const skillSearchOpen = authorDialog === "skills" || creatorDialog === "search";
  const skillSearchQuery = authorDialog === "skills" ? authorQuery : creatorQuery;
  const skillNeedle = skillSearchQuery.trim();
  // Suggestions belong to the query they answered; a newer query shows as loading until its reply lands.
  const librarySuggestions = skillNeedle && suggestResult.query === skillNeedle ? suggestResult.rows : [];
  const libraryLoading = Boolean(skillNeedle) && suggestResult.query !== skillNeedle;

  useEffect(() => {
    if (!skillSearchOpen || !skillNeedle) return;
    let alive = true;
    backend
      .listSkills(skillNeedle)
      .then((rows) => {
        if (alive) setSuggestResult({ query: skillNeedle, rows: rows.slice(0, 8) });
      })
      .catch(() => {
        if (alive) setSuggestResult({ query: skillNeedle, rows: [] });
      });
    return () => {
      alive = false;
    };
  }, [skillSearchOpen, skillNeedle]);

  useEffect(() => {
    if (authorDialog !== "create") return;
    let alive = true;
    backend
      .documentSkills()
      .then((rows) => {
        if (alive) setPublishedSkills(rows);
      })
      .catch(() => {
        if (alive) setPublishedSkills([]);
      });
    return () => {
      alive = false;
    };
  }, [authorDialog]);

  const suggestions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return users
      .filter((account) => {
        if (!needle) return true;
        return (
          account.name.toLowerCase().includes(needle) ||
          account.email.toLowerCase().includes(needle) ||
          account.role.toLowerCase().includes(needle)
        );
      })
      .slice(0, 6);
  }, [users, query]);

  useEffect(() => {
    function onPointer(event: PointerEvent) {
      if (!searchRef.current?.contains(event.target as Node)) setSuggestOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, []);

  function pickSuggestion(account: BackendUserSummary) {
    setQuery(account.name);
    setSelected("user-report");
    setSuggestOpen(false);
  }

  const closeDialog = useCallback(() => {
    if (busy) return;
    setDialog(null);
    setPendingDeactivate(null);
    setDeactivateQuery("");
    setFormError(null);
  }, [busy]);

  const activeTile = tiles.find((tile) => tile.key === selected) ?? tiles[0];

  const visibleSkills = useMemo(
    () => skills.filter((skill) => skillMatches(home.persona, activeTile?.key, skill)),
    [skills, home.persona, activeTile]
  );
  const visibleDocs = useMemo(
    () => documents.filter((doc) => docMatches(activeTile?.key, doc)),
    [documents, activeTile]
  );
  const visibleUsers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return users.filter((user) => {
      if (activeTile?.key === "pending-users" && user.status !== "pending") return false;
      if (activeTile?.key === "active-users" && (user.status === "inactive" || user.status === "pending")) return false;
      if (activeTile?.key === "inactive-users" && user.status !== "inactive") return false;
      if (!needle) return true;
      return (
        user.name.toLowerCase().includes(needle) ||
        user.email.toLowerCase().includes(needle) ||
        user.role.toLowerCase().includes(needle)
      );
    });
  }, [users, query, activeTile]);

  async function addUser(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await backend.createUser(draft);
      toast.success(`Account created for ${draft.name.trim()}`);
      setDraft({ name: "", email: "", persona: "document-creator" });
      setDialog(null);
      onChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    backend
      .skillTasks()
      .then((rows) => {
        if (alive) setTestTasks(rows);
      })
      .catch(() => {
        if (alive) setTestTasks([]);
      });
    return () => {
      alive = false;
    };
  }, [home]);

  async function createDocument(event: FormEvent) {
    event.preventDefault();
    if (!docTitle.trim() || !docSkillId) {
      setFormError("Enter a title and choose a published skill.");
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      const created = await backend.startDocument(docSkillId, docTitle.trim(), docSourceIds);
      toast.success(`Created ${created.title}`);
      setDocTitle("");
      setDocSkillId("");
      setDocSourceIds([]);
      setAuthorDialog(null);
      router.push(`/docgen/${encodeURIComponent(created.id)}`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function closeCreateDocument() {
    if (busy) return;
    setAuthorDialog(null);
    setDocSourceIds([]);
    setFormError(null);
  }

  async function setRole(email: string, persona: string) {
    if (!persona) return;
    setFormError(null);
    setBusy(true);
    try {
      const updated = await backend.setUserRole(email, persona);
      toast.success(`${updated.name} is now ${updated.role}`);
      onChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(email: string, status: "active" | "inactive") {
    setFormError(null);
    setBusy(true);
    try {
      const updated = await backend.setUserStatus(email, status);
      toast.success(`${updated.name} ${status === "inactive" ? "deactivated" : "activated"}`);
      setDialog(null);
      setPendingDeactivate(null);
      setDeactivateQuery("");
      onChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const showSkills = home.persona === "skills-creator" || home.persona === "business-admin";
  const showDocs = home.persona === "document-creator" && canAccess("docgen");
  const showUsers = home.persona === "administrator" || home.persona === "system-admin";
  const showUsage = activeTile?.key === "skill-usage";
  const showAudit = activeTile?.key === "audit";
  const userReport = activeTile?.key === "user-report";
  const activeSystemAdmins = users.filter(
    (account) => account.role === "System Administrator" && account.status !== "inactive"
  ).length;
  const deactivatable = users.filter(
    (account) =>
      account.status === "active" &&
      account.email !== signedIn?.email &&
      !(account.role === "System Administrator" && activeSystemAdmins <= 1)
  );
  const deactivateNeedle = deactivateQuery.trim().toLowerCase();
  const deactivateChoices = deactivatable.filter((account) => {
    if (!deactivateNeedle) return true;
    return (
      account.name.toLowerCase().includes(deactivateNeedle) ||
      account.email.toLowerCase().includes(deactivateNeedle) ||
      account.role.toLowerCase().includes(deactivateNeedle)
    );
  });

  const jumps = (
    <div className="flex flex-wrap justify-end gap-2">
      {home.persona === "skills-creator" && can("skill.create") && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setFormError(null);
            router.push("/skills/new");
          }}
        >
          Create New Skill
        </button>
      )}
      {home.persona === "skills-creator" && canAccess("skills") && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setCreatorQuery("");
            setCreatorDialog("search");
          }}
        >
          Search Skill Studio
        </button>
      )}
      {home.persona === "document-creator" && canAccess("docgen") && can("docgen.create") && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setFormError(null);
            setAuthorQuery("");
            setAuthorDialog("create");
          }}
        >
          Create New Document
        </button>
      )}
      {home.persona === "document-creator" && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setAuthorQuery("");
            setAuthorDialog("skills");
          }}
        >
          Search Skill Studio
        </button>
      )}
      {home.persona === "document-creator" && canAccess("docgen") && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setAuthorQuery("");
            setAuthorDialog("documents");
          }}
        >
          Search Documents
        </button>
      )}
      {home.persona === "business-admin" && (
        <>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setCreatorQuery("");
              setCreatorDialog("search");
            }}
          >
            Search Skill Studio
          </button>
          {canAccess("docgen") && (
            <Link href="/docgen" className="btn btn-secondary">
              Search Documents
            </Link>
          )}
        </>
      )}
      {showUsers && can("user.manage") && (
        <>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setFormError(null);
              setDialog("add");
            }}
          >
            Add New User
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setFormError(null);
              setPendingDeactivate(null);
              setDeactivateQuery("");
              setDialog("deactivate");
            }}
          >
            Deactivate User
          </button>
        </>
      )}
    </div>
  );

  return (
    <div>
      <header className="mb-6">
        <p className="eyebrow mb-1.5">{home.kicker}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <h1 className="title-mark shrink-0 text-[28px] font-bold tracking-[-0.03em]">
            {home.greeting}
          </h1>
          {showUsers ? (
            <div className="flex min-w-0 flex-1 justify-center">
            <div ref={searchRef} className="relative z-20 w-full max-w-[360px]">
              <label className="sr-only" htmlFor="user-search">
                Search for user
              </label>
              <input
                id="user-search"
                value={query}
                role="combobox"
                aria-expanded={suggestOpen}
                aria-controls="user-search-suggestions"
                aria-autocomplete="list"
                autoComplete="off"
                onFocus={() => setSuggestOpen(true)}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSuggestActive(0);
                  setSuggestOpen(true);
                  if (selected !== "pending-users" && selected !== "active-users" && selected !== "inactive-users" && selected !== "user-report") {
                    setSelected("user-report");
                  }
                }}
                onKeyDown={(event) => {
                  if (!suggestOpen || suggestions.length === 0) return;
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setSuggestActive((index) => Math.min(index + 1, suggestions.length - 1));
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setSuggestActive((index) => Math.max(index - 1, 0));
                  } else if (event.key === "Enter" && suggestions[suggestActive]) {
                    event.preventDefault();
                    pickSuggestion(suggestions[suggestActive]);
                  } else if (event.key === "Escape") {
                    setSuggestOpen(false);
                  }
                }}
                placeholder="Search for user"
                className="w-full rounded-full border border-hairline bg-white px-4 py-2 text-[13px]"
              />
              {suggestOpen && (
                <div id="user-search-suggestions" className="search-menu text-left" role="listbox" aria-label="User suggestions">
                  {suggestions.length === 0 ? (
                    <p className="search-empty">No users match.</p>
                  ) : (
                    suggestions.map((account, index) => (
                      <button
                        key={account.email}
                        type="button"
                        role="option"
                        aria-selected={index === suggestActive}
                        className={`search-hit${index === suggestActive ? " is-active" : ""}`}
                        onMouseEnter={() => setSuggestActive(index)}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          pickSuggestion(account);
                        }}
                      >
                        <span>
                          <strong>{account.name}</strong>
                          <span>
                            {account.email} · {account.role}
                            {account.status === "inactive" ? " · inactive" : ""}
                          </span>
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            </div>
          ) : (
            <div className="flex-1" />
          )}
          <div className="ml-auto max-w-full">{jumps}</div>
        </div>
        <p className="mt-2 max-w-[640px] text-[14px] leading-[1.6] text-muted">
          {home.lede}
        </p>
      </header>

      {testTasks.length > 0 && (
        <section className="surface-card mb-6 overflow-hidden">
          <div className="flex items-end justify-between gap-4 px-5 py-4">
            <div>
              <h2 className="card-title">Skills to test</h2>
              <p className="mt-1 text-[13px] leading-5 text-muted">
                Open a skill, generate a document, and leave your comments.
              </p>
            </div>
            <span className="shrink-0 rounded-full bg-[#f4f4f5] px-2.5 py-1 text-[12px] font-medium text-[#3f3f46]">
              {testTasks.length} ready
            </span>
          </div>
          <PagedBlock rows={testTasks} pageSize={CARD_PAGE} barClassName="border-t border-hairline px-5 py-3">
            {(tasks) => (
              <ul className="border-t border-hairline">
                {tasks.map((task) => (
                  <li key={task.id} className="flex items-center gap-4 border-t border-hairline px-5 py-4 first:border-t-0">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#f6f3ff] text-[#5b21b6]" aria-hidden>
                      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none">
                        <path d="M7 3.5h7.2L19 8.2V20.5H7V3.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                        <path d="M14 3.8V8.2h4.3" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                        <path d="M9.5 12.5h5M9.5 16h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                      </svg>
                    </span>
                    <Link href={`/skills/${task.id}`} className="min-w-0 flex-1 text-ink no-underline hover:text-[#6b38fb]">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-[14px] font-semibold tracking-[-0.011em]">{task.name}</p>
                        <span className="rounded-full bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46]">
                          SME MVP Test
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[12px] leading-5 text-muted">
                        {task.owner ? `From ${task.owner}` : "Ready for your test"}
                        {task.description ? ` · ${task.description}` : ""}
                      </p>
                    </Link>
                    <Link href={`/skills/${task.id}`} className="btn btn-secondary shrink-0">
                      Test Skill
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </PagedBlock>
        </section>
      )}

      <div className={`mb-6 grid gap-3 ${tiles.length > 4 ? "grid-cols-3" : "grid-cols-2"}`}>
        {tiles.map((tile) => {
          const on = tile.key === activeTile?.key;
          return (
            <button
              key={tile.key}
              type="button"
              onClick={() => setSelected(tile.key)}
              className={`surface-card px-4 py-3 text-left transition-colors ${on ? "border-[#18181b] bg-[#fafafa]" : "hover:bg-[#fcfcfd]"}`}
              aria-pressed={on}
            >
              <div className="stat-n">{tile.count}</div>
              <div className="mt-1 text-[13px] text-muted">{tile.label}</div>
            </button>
          );
        })}
      </div>

      <FavoritesCard
        items={favorites.items}
        busy={favorites.busy}
        onRemove={(item) => void favorites.toggle(item.kind, item.id)}
      />

      {dialog === "add" && (
        <Modal title="Add New User" label="Add New User" onClose={closeDialog}>
          <form onSubmit={addUser} className="grid gap-2">
            <input
              required
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              placeholder="Name"
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
            />
            <input
              required
              type="email"
              value={draft.email}
              onChange={(event) => setDraft({ ...draft, email: event.target.value })}
              placeholder="Email"
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
            />
            <select
              value={draft.persona}
              onChange={(event) => setDraft({ ...draft, persona: event.target.value })}
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
            >
              {PERSONA_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            {formError && <p className="text-[13px] text-status-author">{formError}</p>}
            <div className="mt-2 flex gap-2">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !draft.name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(draft.email.trim())}
              >
                {busy ? "Creating…" : "Create Account"}
              </button>
              <button type="button" className="btn btn-secondary" onClick={closeDialog} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {dialog === "deactivate" && (
        <Modal title="Deactivate User" label="Deactivate User" onClose={closeDialog}>
          {pendingDeactivate ? (
            <div className="grid gap-3">
              <p className="text-[13px]">
                Deactivate {pendingDeactivate.name}? They will not be able to sign in.
              </p>
              <p className="text-[12px] text-faint">
                {pendingDeactivate.email} · {pendingDeactivate.role}
              </p>
              {formError && <p className="text-[13px] text-status-author">{formError}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => void setStatus(pendingDeactivate.email, "inactive")}
                >
                  {busy ? "Deactivating…" : "Deactivate"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    setPendingDeactivate(null);
                    setFormError(null);
                  }}
                >
                  Back
                </button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3">
              <input
                value={deactivateQuery}
                onChange={(event) => setDeactivateQuery(event.target.value)}
                placeholder="Name, email, or role"
                className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
              />
              {deactivateChoices.length === 0 ? (
                <Empty>
                  {deactivatable.length > 0 && deactivateQuery.trim()
                    ? "No one matches that search."
                    : "No other active users can be deactivated."}
                </Empty>
              ) : (
                <ul>
                  {deactivateChoices.map((account) => (
                    <li
                      key={account.email}
                      className="flex items-center justify-between gap-3 border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium">{account.name}</div>
                        <div className="truncate text-[11px] text-faint">
                          {account.email} · {account.role}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => setPendingDeactivate(account)}
                      >
                        Deactivate
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Modal>
      )}

      {creatorDialog === "search" && (
        <Modal title="Search Skill Studio" label="Search Skill Studio" onClose={() => setCreatorDialog(null)}>
          <div className="grid gap-3">
            <input
              value={creatorQuery}
              onChange={(event) => setCreatorQuery(event.target.value)}
              placeholder="Skill name"
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
              autoFocus
            />
            <SkillSuggestions query={creatorQuery} loading={libraryLoading} skills={librarySuggestions} />
          </div>
        </Modal>
      )}

      {publishSkill && (
        <PublicationRequest
          skillId={publishSkill.id}
          onClose={() => setPublishSkill(null)}
          onSubmitted={() => {
            setPublishSkill(null);
            toast.success("Submitted to the Business Administrator for review");
            onChanged();
          }}
        />
      )}

      {creatorDialog === "submit" && submitSkill && (
        <ReviewerPicker
          skillId={submitSkill.id}
          currentEmail={signedIn?.email}
          onClose={() => {
            setCreatorDialog(null);
            setSubmitSkill(null);
          }}
          onShared={(updated) => {
            setCreatorDialog(null);
            setSubmitSkill(null);
            const count = updated.testers?.length ?? 0;
            toast.success(`Sent for review to ${count} SME${count === 1 ? "" : "s"}`);
            onChanged();
          }}
        />
      )}

      {authorDialog === "create" && (
        <Modal title="Create New Document" label="Create New Document" onClose={closeCreateDocument}>
          <form onSubmit={createDocument} className="grid gap-2">
            <input
              required
              value={docTitle}
              onChange={(event) => setDocTitle(event.target.value)}
              placeholder="Document title"
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
            />
            <select
              required
              value={docSkillId}
              onChange={(event) => setDocSkillId(event.target.value)}
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
            >
              <option value="">Choose a published skill…</option>
              {publishedSkills.map((skill) => (
                <option key={skill.id} value={skill.id}>
                  {skill.name}
                </option>
              ))}
            </select>
            {publishedSkills.length === 0 && (
              <p className="text-[13px] text-muted">No published skills are available yet.</p>
            )}
            <LibrarySourcePicker value={docSourceIds} onChange={setDocSourceIds} disabled={busy} />
            {formError && <p className="text-[13px] text-status-author">{formError}</p>}
            <div className="mt-2 flex gap-2">
              <button type="submit" className="btn btn-primary" disabled={busy || !docTitle.trim() || !docSkillId}>
                {busy ? "Creating…" : "Create Document"}
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeCreateDocument}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {authorDialog === "skills" && (
        <Modal title="Search Skill Studio" label="Search Skill Studio" onClose={() => setAuthorDialog(null)}>
          <div className="grid gap-3">
            <input
              value={authorQuery}
              onChange={(event) => setAuthorQuery(event.target.value)}
              placeholder="Skill name or owner"
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
              autoFocus
            />
            <SkillSuggestions query={authorQuery} loading={libraryLoading} skills={librarySuggestions} />
          </div>
        </Modal>
      )}

      {authorDialog === "documents" && (
        <Modal title="Search Documents" label="Search Documents" onClose={() => setAuthorDialog(null)}>
          <div className="grid gap-3">
            <input
              value={authorQuery}
              onChange={(event) => setAuthorQuery(event.target.value)}
              placeholder="Title or status"
              className="rounded-lg border border-hairline px-3 py-2 text-[13px]"
              autoFocus
            />
            {documentHits.length === 0 ? (
              <Empty>No documents match.</Empty>
            ) : (
              <ul>
                {documentHits.map((doc) => (
                  <li key={doc.id} className="flex items-center justify-between gap-3 border-t border-hairline py-2.5 text-[13px] first:border-t-0">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{doc.title}</div>
                      <div className="truncate text-[11px] text-faint">{doc.meta}</div>
                    </div>
                    <StatusPill status={doc.status} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      )}

      {showSkills && !showUsage && !showAudit && (
        <ListCard title={activeTile?.label ?? "Skills"}>
          {visibleSkills.length === 0 ? (
            <Empty>Nothing in this tile.</Empty>
          ) : (
            <PagedBlock rows={visibleSkills} pageSize={CARD_PAGE}>
              {(rows) => (
                <ul>
                  {rows.map((skill) =>
                    home.persona === "skills-creator" ? (
                      <li
                        key={skill.id}
                        className="flex items-center justify-between gap-3 border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                      >
                        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => router.push(`/skills/${skill.id}`)}>
                          <div className="truncate font-medium">{skill.name}</div>
                          <div className="truncate text-[11px] text-faint">{skill.meta}</div>
                        </button>
                        {skillStar(skill)}
                        {activeTile?.key === "in-progress" && can("skill.create") && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => {
                              setFormError(null);
                              setSubmitSkill(skill);
                              setCreatorDialog("submit");
                            }}
                          >
                            Send for MVP Test
                          </button>
                        )}
                        {activeTile?.key === "mvp-complete" && can("skill.create") && (
                          <HoverHint
                            hint={skill.testing_passed ? null : "Every SME must pass the skill first. Open it to see each outcome."}
                          >
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={!skill.testing_passed}
                              onClick={() => setPublishSkill(skill)}
                            >
                              Submit for Admin Review
                            </button>
                          </HoverHint>
                        )}
                      </li>
                    ) : home.persona === "business-admin" ? (
                      <li
                        key={skill.id}
                        className="flex items-center justify-between gap-3 border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                      >
                        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => router.push(`/skills/${skill.id}`)}>
                          <div className="truncate font-medium hover:text-[#6b38fb]">{skill.name}</div>
                          <div className="truncate text-[11px] text-faint">{skill.meta}</div>
                        </button>
                        {skillStar(skill)}
                        {activeTile?.key === "pending" && can("skill.publish") ? (
                          <button type="button" className="btn btn-secondary shrink-0" onClick={() => router.push(`/skills/${skill.id}`)}>
                            Review &amp; Publish
                          </button>
                        ) : (
                          <button type="button" className="btn btn-secondary shrink-0" onClick={() => router.push(`/skills/${skill.id}`)}>
                            Open
                          </button>
                        )}
                      </li>
                    ) : (
                      <Item key={skill.id} title={skill.name} meta={skill.meta} status={skill.status} trailing={skillStar(skill)} />
                    )
                  )}
                </ul>
              )}
            </PagedBlock>
          )}
        </ListCard>
      )}

      {showDocs && (
        <ListCard title={activeTile?.label ?? "Documents"}>
          {visibleDocs.length === 0 ? (
            <Empty>Nothing in this tile.</Empty>
          ) : (
            <PagedBlock rows={visibleDocs} pageSize={CARD_PAGE}>
              {(rows) => (
                <ul>
                  {rows.map((doc) => (
                    <li
                      key={doc.id}
                      className="flex items-center gap-3 border-t border-hairline first:border-t-0"
                    >
                      <Link
                        href={`/docgen/${doc.id}`}
                        className="block min-w-0 flex-1 py-2.5 text-[13px] text-inherit no-underline hover:text-ink"
                      >
                        <div className="truncate font-medium">{doc.title}</div>
                        <div className="truncate text-[11px] text-faint">{doc.meta}</div>
                      </Link>
                      <FavoriteStar
                        on={favorites.has("doc", doc.id)}
                        name={doc.title}
                        busy={favorites.busy}
                        onToggle={() => void favorites.toggle("doc", doc.id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </ListCard>
      )}

      {home.persona === "document-creator" && !canAccess("docgen") && (
        <Empty>{DOCUMENTS_UNAVAILABLE}</Empty>
      )}

      {showUsers && !showUsage && !showAudit && (
        <ListCard title={activeTile?.label ?? "Users"}>
          {activeTile?.key === "pending-users" && (
            <p className="pb-2 text-[12px] leading-5 text-muted">
              These people signed in for the first time. Choose a role to give them access.
            </p>
          )}
          {formError && !dialog && <p className="pb-2 text-[13px] text-status-author">{formError}</p>}
          {visibleUsers.length === 0 ? (
            <Empty>{activeTile?.key === "pending-users" ? "No one is waiting for a role." : "No users match."}</Empty>
          ) : (
            <PagedBlock rows={visibleUsers} pageSize={CARD_PAGE}>
              {(rows) => (
            <ul>
              {rows.map((user) => (
                <li
                  key={user.email}
                  className="flex items-center justify-between gap-3 border-t border-hairline py-2.5 text-[13px] first:border-t-0"
                >
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium">{user.name}</span>
                      <StatusPill status={user.status === "inactive" ? "inactive" : user.status === "pending" ? "pending role" : "active"} />
                    </div>
                    <div className="truncate text-[11px] text-faint">
                      {user.email} · {user.role}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {userReport && (
                      <span className="text-[11px] text-faint">
                        {user.skill_count} {user.skill_count === 1 ? "skill" : "skills"} · {user.doc_count}{" "}
                        {user.doc_count === 1 ? "document" : "documents"}
                      </span>
                    )}
                    {can("user.manage") && !userReport && user.email !== signedIn?.email && user.status !== "inactive" && (
                      <select
                        aria-label={`Role for ${user.name}`}
                        className="rounded-lg border border-hairline bg-white px-2 py-1.5 text-[12px]"
                        value={user.persona ?? ""}
                        disabled={busy}
                        onChange={(event) => void setRole(user.email, event.target.value)}
                      >
                        {!user.persona && <option value="">Choose a role…</option>}
                        {PERSONA_OPTIONS.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {can("user.manage") && !userReport && deactivatable.some((account) => account.email === user.email) && (
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => {
                          setFormError(null);
                          setPendingDeactivate(user);
                          setDialog("deactivate");
                        }}
                      >
                        Deactivate
                      </button>
                    )}
                    {can("user.manage") && !userReport && user.status === "inactive" && (
                      <button type="button" className="btn btn-secondary" onClick={() => setStatus(user.email, "active")}>
                        Activate
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
              )}
            </PagedBlock>
          )}
        </ListCard>
      )}

      {showUsage && (
        <ListCard title="Skill Usage Report">
          {usage.length === 0 ? (
            <Empty>No documents linked to skills yet.</Empty>
          ) : (
            <PagedBlock rows={usage} pageSize={CARD_PAGE}>
              {(rows) => (
                <ul>
                  {rows.map((row) => (
                    <Item
                      key={row.skill_id}
                      href={canAccess("skills") ? `/skills/${row.skill_id}` : undefined}
                      title={row.name}
                      meta={`${row.approved_count} approved`}
                      status={`${row.doc_count} ${row.doc_count === 1 ? "doc" : "docs"}`}
                    />
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </ListCard>
      )}

      {showAudit && (
        <ListCard title="Audit Trail">
          {activity.length === 0 ? (
            <Empty>No activity recorded yet.</Empty>
          ) : (
            <PagedBlock rows={activity} pageSize={CARD_PAGE}>
              {(rows) => (
                <ul>
                  {rows.map((item, index) => (
                    <li key={`${item.at}-${index}`} className="border-t border-hairline py-2.5 text-[13px] first:border-t-0">
                      <div>{item.text}</div>
                      <div className="text-[11px] text-faint">
                        {[item.who, formatClock(item.at_iso, item.at)].filter(Boolean).join(" · ")}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </PagedBlock>
          )}
        </ListCard>
      )}
    </div>
  );
}

function tilesFor(
  persona: string,
  skills: BackendSkillSummary[],
  documents: BackendDocumentSummary[],
  users: BackendUserSummary[],
  usageCount: number,
  activityCount: number
): Tile[] {
  const count = (statuses: string[]) => skills.filter((skill) => statuses.includes(skill.status)).length;
  if (persona === "skills-creator") {
    return [
      { key: "in-progress", label: "My Skills - In Progress (Skill Optimization)", count: count(["draft"]) },
      { key: "mvp-review", label: "My Skills - MVP Test", count: count(["mvp-review"]) },
      { key: "mvp-complete", label: "My Skills - MVP Test Complete", count: count(["mvp-complete"]) },
      { key: "rejected", label: "My Skills - Rejected", count: skills.filter(rejectedByBusinessAdmin).length },
      { key: "published", label: "My Skills - Approved", count: count(["published"]) },
      { key: "needs-review", label: "My Skills - Admin Review", count: count(["needs-review"]) },
    ];
  }
  if (persona === "document-creator") {
    return [
      {
        key: "draft",
        label: "My Documents (Draft)",
        count: documents.filter((doc) => doc.status !== "approved").length,
      },
      {
        key: "complete",
        label: "My Documents (Complete)",
        count: documents.filter((doc) => doc.status === "approved").length,
      },
    ];
  }
  if (persona === "business-admin") {
    return [
      { key: "pending", label: "Skills - Publish Requests", count: count(["needs-review"]) },
      { key: "published", label: "Skills - Approved", count: count(["published"]) },
      { key: "archived", label: "Skills - Archived", count: count(["archived"]) },
      { key: "skill-usage", label: "Skill Usage Report", count: usageCount },
      { key: "audit", label: "Audit Trail", count: activityCount },
    ];
  }
  if (persona === "administrator" || persona === "system-admin") {
    return [
      { key: "pending-users", label: "Pending Role", count: users.filter((user) => user.status === "pending").length },
      { key: "active-users", label: "Active Users", count: users.filter((user) => user.status === "active").length },
      { key: "inactive-users", label: "Inactive Users", count: users.filter((user) => user.status === "inactive").length },
      { key: "user-report", label: "User Report", count: users.length },
      { key: "skill-usage", label: "Skill Usage Report", count: usageCount },
      { key: "audit", label: "Audit Trail", count: activityCount },
    ];
  }
  return [];
}

// A rejected skill goes back to Draft; older records may still carry the status "rejected".
function rejectedByBusinessAdmin(skill: BackendSkillSummary): boolean {
  return skill.status === "rejected" || (skill.status === "draft" && skill.returned_by === "business-admin");
}

function skillMatches(persona: string, key: string | undefined, skill: BackendSkillSummary): boolean {
  if (persona === "skills-creator") {
    if (key === "in-progress") return skill.status === "draft";
    if (key === "mvp-review") return skill.status === "mvp-review";
    if (key === "mvp-complete") return skill.status === "mvp-complete";
    if (key === "rejected") return rejectedByBusinessAdmin(skill);
    if (key === "published") return skill.status === "published";
    if (key === "needs-review") return skill.status === "needs-review";
  }
  if (persona === "business-admin") {
    if (key === "pending") return skill.status === "needs-review";
    if (key === "published") return skill.status === "published";
    if (key === "archived") return skill.status === "archived";
  }
  return false;
}

function docMatches(key: string | undefined, doc: BackendDocumentSummary): boolean {
  if (key === "complete") return doc.status === "approved";
  if (key === "draft") return doc.status !== "approved";
  return false;
}

function Modal({
  title,
  label,
  onClose,
  children,
}: {
  title: string;
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={label}>
        <div className="border-b border-hairline px-5 py-4">
          <h2 className="text-[15px] font-semibold">{title}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

function ListCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="surface-card mb-4 px-5 py-4">
      <h2 className="card-title mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Item({ title, meta, status, href, trailing }: { title: string; meta: string; status: string; href?: string; trailing?: React.ReactNode }) {
  const body = (
    <>
      <div className="min-w-0">
        <div className="truncate font-medium">{title}</div>
        <div className="truncate text-[11px] text-faint">{meta}</div>
      </div>
      <StatusPill status={status} />
    </>
  );
  return (
    <li className="flex items-center gap-2 border-t border-hairline text-[13px] first:border-t-0">
      {href ? (
        <Link href={href} className="-mx-2 flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-ink no-underline hover:bg-[#f6f7f9]">
          {body}
        </Link>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3 py-2.5">{body}</div>
      )}
      {trailing}
    </li>
  );
}

function StatusPill({ status }: { status: string }) {
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-[#f0f1f3] px-2 py-0.5 font-mono text-[10px] uppercase text-muted">
      {status}
    </span>
  );
}

function SkillSuggestions({
  query,
  loading,
  skills,
}: {
  query: string;
  loading: boolean;
  skills: BackendSkillSummary[];
}) {
  if (!query.trim()) return <Empty>Type a skill name to see suggestions.</Empty>;
  if (loading) return <Empty>Searching…</Empty>;
  if (skills.length === 0) return <Empty>No skills match.</Empty>;
  return (
    <ul role="listbox" aria-label="Skill suggestions">
      {skills.map((skill) => (
        <li key={skill.id} className="border-t border-hairline text-[13px] first:border-t-0">
          <Link href={`/skills/${skill.id}`} className="-mx-2 block rounded-lg px-2 py-2.5 text-ink no-underline hover:bg-[#f6f7f9]">
            <div className="font-medium">{skill.name}</div>
            <div className="text-[11px] text-faint">
              {skill.meta} · {skill.status}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-[13px] text-muted">{children}</p>;
}
