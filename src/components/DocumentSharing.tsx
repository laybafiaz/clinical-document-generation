"use client";

import { useRef, useState } from "react";
import {
  inviteAuthor,
  removeAuthor,
  scopeLabel,
  searchInvitees,
  setSectionLocks,
  type Collaborator,
  type Invitee,
  type SharingView,
} from "@/lib/client/documentSharing";
import { SkillDialog } from "./SkillDialog";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The document author's Share button and dialog: invite Document Authors to the whole document or chosen
// sections, change or remove them, and lock sections nobody else may change. Every change answers with the new
// sharing view, which the page uses to decide what each person may edit.
export function DocumentSharing({ docId, sharing, onChange }: { docId: string; sharing: SharingView; onChange: (view: SharingView) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Invitee[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [invitee, setInvitee] = useState<{ email: string; name: string } | null>(null);
  const [wholeDocument, setWholeDocument] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeq = useRef(0);

  function search(q: string) {
    const seq = ++searchSeq.current;
    setSearchError(null);
    searchInvitees(docId, q)
      .then((users) => {
        if (seq === searchSeq.current) setResults(users);
      })
      .catch((err) => {
        if (seq === searchSeq.current) setSearchError(message(err));
      });
  }

  function openDialog() {
    setOpen(true);
    setError(null);
    setInvitee(null);
    setConfirming(null);
    search(query);
  }

  function changeQuery(q: string) {
    setQuery(q);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => search(q), 250);
  }

  function choose(person: { email: string; name: string }, existing?: Collaborator) {
    setInvitee(person);
    setError(null);
    setWholeDocument(existing ? existing.scope === "document" : true);
    setPicked(existing && existing.scope === "sections" ? existing.section_ids : []);
  }

  const run = async (key: string, change: () => Promise<SharingView>) => {
    setBusy(key);
    setError(null);
    try {
      onChange(await change());
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  async function invite() {
    if (!invitee) return;
    const sectionIds = picked.filter((id) => !sharing.locked_section_ids.includes(id));
    const ok = await run("invite", () => inviteAuthor(docId, invitee.email, wholeDocument ? [] : sectionIds));
    if (ok) {
      setInvitee(null);
      search(query);
    }
  }

  async function remove(person: Collaborator) {
    const ok = await run(`remove:${person.email}`, () => removeAuthor(docId, person.email));
    setConfirming(null);
    if (ok) search(query);
  }

  // The whole list is sent each time, so the toggles stay disabled until the last change is saved.
  function toggleLock(sectionId: string) {
    if (busy) return;
    const locked = sharing.locked_section_ids;
    const next = locked.includes(sectionId) ? locked.filter((id) => id !== sectionId) : [...locked, sectionId];
    void run(`lock:${sectionId}`, () => setSectionLocks(docId, next));
  }

  const count = sharing.collaborators.length;
  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={openDialog}>
        {count ? `Share (${count})` : "Share"}
      </button>
      {open && (
        <SkillDialog title="Authors and locks" eyebrow="This document" labelledBy="document-sharing-title" onClose={() => setOpen(false)}>
          <SharingPanel
            sharing={sharing}
            query={query}
            results={results}
            searchError={searchError}
            invitee={invitee}
            wholeDocument={wholeDocument}
            picked={picked}
            busy={busy}
            error={error}
            confirming={confirming}
            onQuery={changeQuery}
            onChoose={(person) =>
              choose(
                person,
                sharing.collaborators.find((item) => item.email === person.email),
              )
            }
            onEdit={(person) => choose(person, person)}
            onWholeDocument={setWholeDocument}
            onToggleSection={(id) => setPicked((prev) => (prev.includes(id) ? prev.filter((other) => other !== id) : [...prev, id]))}
            onInvite={() => void invite()}
            onCancelInvite={() => setInvitee(null)}
            onAskRemove={(person) => setConfirming(person.email)}
            onCancelRemove={() => setConfirming(null)}
            onRemove={(person) => void remove(person)}
            onToggleLock={toggleLock}
          />
        </SkillDialog>
      )}
    </>
  );
}

export interface SharingPanelProps {
  sharing: SharingView;
  query: string;
  results: Invitee[] | null;
  searchError: string | null;
  // The person being invited, or whose sections are being changed.
  invitee: { email: string; name: string } | null;
  wholeDocument: boolean;
  picked: string[];
  // What is being saved: "invite", "remove:<email>" or "lock:<sectionId>".
  busy: string | null;
  error: string | null;
  confirming: string | null;
  onQuery: (q: string) => void;
  onChoose: (person: Invitee) => void;
  onEdit: (person: Collaborator) => void;
  onWholeDocument: (whole: boolean) => void;
  onToggleSection: (sectionId: string) => void;
  onInvite: () => void;
  onCancelInvite: () => void;
  onAskRemove: (person: Collaborator) => void;
  onCancelRemove: () => void;
  onRemove: (person: Collaborator) => void;
  onToggleLock: (sectionId: string) => void;
}

export function SharingPanel(props: SharingPanelProps) {
  const { sharing, invitee, busy, error } = props;
  const already = invitee ? sharing.collaborators.some((item) => item.email === invitee.email) : false;
  // Only the owner changes a locked section, so it is never offered to anyone else, nor listed as theirs.
  const assignable = sharing.sections.filter((section) => !sharing.locked_section_ids.includes(section.id));
  const pickedOpen = props.picked.filter((id) => assignable.some((section) => section.id === id));
  const canSend = Boolean(invitee) && (props.wholeDocument || pickedOpen.length > 0) && !busy;

  return (
    <div className="space-y-5 px-6 py-4">
      <section aria-label="Invite an author" className="space-y-2">
        <p className="eyebrow">Invite an author</p>
        {invitee ? (
          <div className="space-y-3 rounded-lg border border-hairline px-3 py-3">
            <div>
              <p className="text-[13px] font-medium">{invitee.name || invitee.email}</p>
              <p className="text-[11.5px] text-muted">{invitee.email}</p>
            </div>
            <fieldset className="space-y-1.5">
              <legend className="sr-only">What they may write</legend>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="radio" name="sharingScope" checked={props.wholeDocument} onChange={() => props.onWholeDocument(true)} />
                Whole document
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="radio" name="sharingScope" checked={!props.wholeDocument} onChange={() => props.onWholeDocument(false)} />
                Specific sections
              </label>
            </fieldset>
            {!props.wholeDocument &&
              (assignable.length ? (
                <ul className="max-h-48 space-y-1 overflow-y-auto pl-6" aria-label="Sections to assign">
                  {assignable.map((section) => (
                    <li key={section.id}>
                      <label className="flex items-center gap-2 text-[12.5px]">
                        <input type="checkbox" checked={props.picked.includes(section.id)} onChange={() => props.onToggleSection(section.id)} />
                        <span className="min-w-0 truncate">{section.heading}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pl-6 text-[12.5px] text-muted">Every section is locked. Unlock one under Section locks to assign it.</p>
              ))}
            {sharing.locked_section_ids.length > 0 && (
              <p className="text-[11.5px] leading-snug text-muted">
                {props.wholeDocument ? "Locked sections stay read-only for them." : "Locked sections are left out: only you can change them."}
              </p>
            )}
            <div className="flex gap-2">
              <button type="button" className="btn btn-primary btn-sm" disabled={!canSend} onClick={props.onInvite}>
                {busy === "invite" ? "Saving…" : already ? "Update Sections" : "Send Invite"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy === "invite"} onClick={props.onCancelInvite}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <label className="sr-only" htmlFor="sharingSearch">
              Search Document Authors
            </label>
            <input
              id="sharingSearch"
              className="field"
              value={props.query}
              placeholder="Search Document Authors by name or email"
              onChange={(event) => props.onQuery(event.target.value)}
            />
            {props.searchError ? (
              <p className="text-[12.5px] text-status-author" role="alert">
                {props.searchError}
              </p>
            ) : !props.results ? (
              <p className="text-[12.5px] text-muted">Loading…</p>
            ) : !props.results.length ? (
              <p className="text-[12.5px] text-muted">No Document Authors match.</p>
            ) : (
              <ul className="max-h-48 divide-y divide-hairline overflow-y-auto rounded-lg border border-hairline">
                {props.results.map((person) => (
                  <li key={person.email} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{person.name || person.email}</p>
                      <p className="truncate text-[11.5px] text-muted">{person.email}</p>
                    </div>
                    <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => props.onChoose(person)}>
                      {person.invited ? "Change" : "Invite"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section aria-label="Invited authors" className="space-y-2">
        <p className="eyebrow">Invited authors ({sharing.collaborators.length})</p>
        {!sharing.collaborators.length ? (
          <p className="text-[12.5px] text-muted">Nobody else is writing this document yet.</p>
        ) : (
          <ul className="divide-y divide-hairline rounded-lg border border-hairline">
            {sharing.collaborators.map((person) => {
              const removing = busy === `remove:${person.email}`;
              return (
                <li key={person.email} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium" title={person.email}>
                      {person.name || person.email}
                    </p>
                    <p className="truncate text-[11.5px] text-muted">{scopeLabel(person, assignable)}</p>
                  </div>
                  {props.confirming === person.email ? (
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="text-[12px]">Remove?</span>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={removing} onClick={() => props.onRemove(person)}>
                        {removing ? "Removing…" : "Remove"}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={removing} onClick={props.onCancelRemove}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <span className="flex shrink-0 items-center gap-1.5">
                      <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={() => props.onEdit(person)}>
                        Edit
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={() => props.onAskRemove(person)}>
                        Remove
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Section locks" className="space-y-2">
        <p className="eyebrow">Section locks</p>
        <p className="text-[11.5px] leading-snug text-muted">A locked section can only be changed by you, whoever it is assigned to.</p>
        <ul className="divide-y divide-hairline rounded-lg border border-hairline">
          {sharing.sections.map((section) => {
            const locked = sharing.locked_section_ids.includes(section.id);
            return (
              <li key={section.id} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[13px]">{section.heading}</span>
                <label className="flex shrink-0 items-center gap-1.5 text-[12px]">
                  <input
                    type="checkbox"
                    checked={locked}
                    disabled={Boolean(busy)}
                    onChange={() => props.onToggleLock(section.id)}
                    aria-label={`Lock ${section.heading}`}
                  />
                  {locked ? "Locked" : "Lock"}
                </label>
              </li>
            );
          })}
        </ul>
      </section>

      {error && (
        <p className="text-[12.5px] text-status-author" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
