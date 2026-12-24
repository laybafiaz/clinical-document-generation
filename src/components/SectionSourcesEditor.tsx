"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { backend, type SkillDetail, type SkillSectionSources } from "@/lib/client/backend";
import { sectionIdsOf } from "@/lib/sampleRun";
import {
  checkSources,
  declaredSources,
  findSection,
  hasProblems,
  linesOf,
  mappedSources,
  sectionsWithSources,
  type SourcesProblems,
} from "@/components/sectionSources";

const sameOwner = (owner: string | undefined, email: string | undefined): boolean =>
  Boolean(owner && email) && owner!.trim().toLowerCase() === email!.trim().toLowerCase();

// The Optimize tab's "Sections and sources" card, for the skill's owner: each section's declared Sources and
// source_mapping, which of the skill's input uploads each matches today (read by the server through the matcher a test
// run uses), and an editor for both. A save changes only that section, through the skill's PATCH. Testers never see it:
// the card is not drawn for anyone but the owner, and the server refuses the read to anyone else.
export function SectionSourcesEditor({
  skill,
  busy,
  onSaved,
}: {
  skill: SkillDetail;
  busy: boolean;
  onSaved: (skill: SkillDetail) => void;
}) {
  const { user } = useAuth();
  if (!user || !sameOwner(skill.owner, user.email)) return null;
  const ids = sectionIdsOf(skill.sections ?? []);
  const rows = (skill.sections ?? []).flatMap((section, index) => {
    if (!ids[index]) return [];
    // Sections whose names give one id ("Safety" and "Safety!") are told apart by their place among those sharing it.
    const occurrence = ids.slice(0, index).filter((id) => id === ids[index]).length;
    return [{ section, index, id: ids[index], occurrence, shared: ids.filter((id) => id === ids[index]).length > 1 }];
  });
  if (!rows.length) return null;
  return (
    <section className="surface-card overflow-hidden" aria-label="Sections and sources">
      <div className="px-5 py-4">
        <h2 className="card-title">Sections and sources</h2>
        <p className="mt-1 text-[12px] leading-5 text-muted">
          What each section draws on. A section names the kinds of document it reads under Sources; a test run matches those names to the input
          documents above.
        </p>
      </div>
      <ul>
        {rows.map(({ section, index, id, occurrence, shared }) => (
          <SectionRow key={`${index}-${id}`} skill={skill} index={index} id={id} occurrence={occurrence} shared={shared} name={String(section.name ?? "")} busy={busy} onSaved={onSaved} />
        ))}
      </ul>
    </section>
  );
}

function SectionRow({
  skill,
  index,
  id,
  occurrence,
  shared,
  name,
  busy,
  onSaved,
}: {
  skill: SkillDetail;
  index: number;
  id: string;
  occurrence: number;
  shared: boolean;
  name: string;
  busy: boolean;
  onSaved: (skill: SkillDetail) => void;
}) {
  const section = skill.sections[index];
  const [open, setOpen] = useState(false);
  const declared = declaredSources(String(section.content ?? ""));
  const mapped = mappedSources(section.metadata);
  return (
    <li className="border-t border-hairline px-5 py-3">
      <button
        type="button"
        className="flex w-full items-center gap-3 text-left"
        aria-expanded={open}
        aria-label={`Sources of ${name || id}`}
        onClick={() => setOpen(!open)}
      >
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{name || id}</span>
        <span className="shrink-0 text-[11.5px] text-muted">
          {declared.length} declared · {mapped.length} mapped
        </span>
      </button>
      {open && shared && (
        <p className="mt-2 text-[12px] leading-5 text-[#92400e]">Another section has a name that gives the same identifier as this one, so the skill file cannot tell them apart by name. Rename one of them to keep them distinct.</p>
      )}
      {open && <SourcesPanel skill={skill} index={index} id={id} occurrence={occurrence} shared={shared} name={name} busy={busy} onSaved={onSaved} />}
    </li>
  );
}

function SourcesPanel({
  skill,
  index,
  id,
  occurrence,
  shared,
  name,
  busy,
  onSaved,
}: {
  skill: SkillDetail;
  index: number;
  id: string;
  occurrence: number;
  shared: boolean;
  name: string;
  busy: boolean;
  onSaved: (skill: SkillDetail) => void;
}) {
  const [view, setView] = useState<SkillSectionSources | null>(null);
  const [failure, setFailure] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    backend
      .skillSectionSources(skill.id, id, shared ? occurrence : undefined)
      .then((found) => live && (setView(found), setFailure("")))
      .catch((error: unknown) => live && setFailure(error instanceof Error ? error.message : "The sources could not be read."));
    return () => {
      live = false;
    };
  }, [skill.id, id, occurrence, shared, version, skill.version]);
  if (failure) return <p role="alert" className="mt-2 text-[12px] text-[#b42318]">{failure}</p>;
  if (!view) return <p className="mt-2 text-[12px] text-muted">Reading the section&apos;s sources.</p>;
  if (!view.reads_sources) {
    return <p className="mt-2 text-[12px] leading-5 text-muted">This section is a {view.kind} section. It reads no sources, so there is nothing to set here.</p>;
  }
  return <SourcesForm skill={skill} index={index} id={id} occurrence={occurrence} name={name} view={view} busy={busy} shared={shared} onReload={() => setVersion(version + 1)} onSaved={(saved) => (setVersion(version + 1), onSaved(saved))} />;
}

function SourcesForm({
  skill,
  index,
  id,
  occurrence,
  name,
  view,
  busy,
  onSaved,
  onReload,
  shared,
}: {
  skill: SkillDetail;
  index: number;
  id: string;
  occurrence: number;
  name: string;
  view: SkillSectionSources;
  busy: boolean;
  onSaved: (skill: SkillDetail) => void;
  // Read the section's sources again, after it was found changed.
  onReload: () => void;
  shared: boolean;
}) {
  const section = skill.sections[index];
  // The server answered for the section this row is: its heading is the row's name. If it is not, the lists belong to
  // another section, and saving would write them over this one.
  const matches = view.heading.trim() === (name.trim() || "Section");
  const [declared, setDeclared] = useState(view.declared.join("\n"));
  const [mapping, setMapping] = useState(view.source_mapping.join("\n"));
  const [problems, setProblems] = useState<SourcesProblems>({ declared: [], mapping: [] });
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  // Set when the section was found changed since the lists being edited were read: its lists now.
  const [changed, setChanged] = useState<{ declared: string[]; mapping: string[] } | null>(null);
  // The section's content as it stood when its lists were read, to tell a later change from the same text.
  const opened = useRef(String(section.content ?? ""));
  const seen = useRef(view);
  useEffect(() => {
    // The server's lists changed (a save, or another edit): the fields follow them.
    if (seen.current === view) return;
    seen.current = view;
    setDeclared(view.declared.join("\n"));
    setMapping(view.source_mapping.join("\n"));
  }, [view]);
  const dirty = declared !== view.declared.join("\n") || mapping !== view.source_mapping.join("\n");

  async function save() {
    const found = checkSources(linesOf(declared), linesOf(mapping), section.metadata);
    setProblems(found);
    setFailure("");
    setChanged(null);
    if (hasProblems(found)) return;
    setSaving(true);
    try {
      // The PATCH replaces the whole section list. So the list is rebuilt from the skill as it stands now, not from this
      // row's props (which an earlier save may have outdated), changing only this section, found by its id, its place
      // among sections sharing that id and its name. Someone else may have changed that section since it was opened: its
      // content is no longer the text read then, or the server now reads other lists from it (compared like with like,
      // server view against server view, never against this file's own reader). Then nothing is sent. The row version
      // read with it goes with the PATCH, which refuses it if the skill moved on since.
      const current = await backend.getSkill(skill.id);
      const at = findSection(current.sections ?? [], id, occurrence, name);
      if (at < 0) throw new Error("This section changed since the page loaded. Reload the skill and try again.");
      const now = await backend.skillSectionSources(skill.id, id, shared ? occurrence : undefined);
      const content = String(current.sections[at].content ?? "");
      if (content !== opened.current || !sameList(now.declared, view.declared) || !sameList(now.source_mapping, view.source_mapping)) {
        opened.current = content;
        return setChanged({ declared: now.declared, mapping: now.source_mapping });
      }
      const sections = sectionsWithSources(current.sections, at, linesOf(declared), linesOf(mapping));
      onSaved(await backend.updateSkill(skill.id, { sections, ...(current.row_version === undefined ? {} : { expected_row_version: current.row_version }) }));
      opened.current = String(sections[at].content ?? "");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "That could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-3 grid gap-3">
      <Matches view={view} />
      <Field label="Sources" hint="One name per line, such as Clinical study report. Leave empty to let the section draw on every input document." value={declared} problems={problems.declared} disabled={busy || saving} onChange={setDeclared} />
      <Field label="Source mapping" hint="One name per line. The writer searches these alongside the section heading; they widen the search, never the documents the section may use." value={mapping} problems={problems.mapping} disabled={busy || saving} onChange={setMapping} />
      {!matches && (
        <p role="alert" className="text-[12px] leading-5 text-[#b42318]">
          These sources belong to a section called {view.heading}, not {name.trim() || "this section"}. Reload the skill before changing them.
        </p>
      )}
      {failure && <p role="alert" className="text-[12px] leading-5 text-[#b42318]">{failure}</p>}
      {changed && (
        <div role="alert" className="text-[12px] leading-5 text-[#b42318]">
          <p>This section changed since you opened it. Nothing was saved. It now reads:</p>
          <p>Sources: {changed.declared.join(", ") || "none"}. Source mapping: {changed.mapping.join(", ") || "none"}.</p>
          <button type="button" className="mt-1 font-medium underline underline-offset-2" onClick={() => (setChanged(null), onReload())}>
            Load the current values
          </button>
        </div>
      )}
      <div>
        <button type="button" className="btn btn-primary" disabled={busy || saving || !dirty || !matches} onClick={() => void save()}>
          {saving ? "Saving" : "Save sources"}
        </button>
      </div>
    </div>
  );
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((value, at) => value.trim() === b[at].trim());

function Field({ label, hint, value, problems, disabled, onChange }: { label: string; hint: string; value: string; problems: string[]; disabled: boolean; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="grid gap-1 text-[12px]">
      <label htmlFor={id} className="font-medium text-muted">{label}</label>
      <textarea
        id={id}
        className="field w-full font-normal"
        rows={3}
        value={value}
        disabled={disabled}
        aria-invalid={problems.length > 0}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
      />
      <span id={`${id}-hint`} className="leading-5 text-muted">{hint}</span>
      {problems.map((problem) => (
        <span key={problem} role="alert" className="leading-5 text-[#b42318]">{problem}</span>
      ))}
    </div>
  );
}

// Which input documents the section's names match today, and what a run does with a name that matches none.
function Matches({ view }: { view: SkillSectionSources }) {
  if (!view.uploads.length) {
    return <p className="text-[12px] leading-5 text-muted">No input documents are uploaded, so nothing can match yet.</p>;
  }
  return (
    <div className="text-[12px] leading-5">
      <p className="font-medium text-muted">Input documents today</p>
      <ul className="mt-1 grid gap-1">
        {view.uploads.map((upload) => {
          const matched = [...upload.declared, ...upload.mapping];
          return (
            <li key={upload.name} className="flex flex-wrap gap-x-2">
              <span className="font-medium text-ink">{upload.name}</span>
              <span className="text-muted">{matched.length ? `matches ${[...new Set(matched)].join(", ")}` : view.declared.length ? "matches none of this section's names" : "no names to match"}</span>
            </li>
          );
        })}
      </ul>
      {view.unmatched_declared.length > 0 && (
        <p className="mt-1 text-[#92400e]">
          No input document matches {view.unmatched_declared.join(", ")}.
          {view.fallback === "all" ? " A run draws on every input document instead." : ""}
          {view.fallback === "none" ? " A run gives this section no source." : ""}
        </p>
      )}
    </div>
  );
}
