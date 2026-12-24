"use client";

import { useEffect, useRef, useState } from "react";
import { backend, type BackendSkillSummary, type SkillDetail } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";
import { sectionSubSkill, subSkillOptions, withSubSkill, type SubSkillOption } from "@/lib/subSkills";

/**
 * On one section heading of an orchestration skill: hand the section to a sub skill. Create one for it (in this
 * skill's package, opened in a new tab), use an existing one, or, once linked, open, replace or remove it.
 */
export function SectionSubSkillMenu({
  skill,
  index,
  busy,
  onWorking,
  onSaved,
}: {
  skill: SkillDetail;
  index: number;
  busy: boolean;
  onWorking: (working: boolean) => void;
  onSaved: (skill: SkillDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [options, setOptions] = useState<SubSkillOption[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const linked = sectionSubSkill(skill.sections[index] ?? {});
  const entry = (skill.sub_skill_package ?? []).find((item) => item.skill_id === linked);
  const name = entry?.name || linked;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function work(action: () => Promise<void>) {
    setOpen(false);
    onWorking(true);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That could not be saved.");
    } finally {
      onWorking(false);
    }
  }

  const create = () =>
    work(async () => {
      const made = await backend.createSectionSubSkill(skill.id, index);
      onSaved(made.skill);
      window.open(`/skills/${encodeURIComponent(made.sub_skill_id)}`, "_blank", "noopener");
    });
  const link = (subSkillId: string) =>
    work(async () => {
      onSaved(await backend.updateSkill(skill.id, { sections: withSubSkill(skill.sections, index, subSkillId) }));
    });

  function pick() {
    setPicking(true);
    if (options) return;
    Promise.all([backend.librarySkills(), backend.listSkills().catch(() => [] as BackendSkillSummary[])])
      .then(([library, own]) => setOptions(subSkillOptions(skill.id, library, own)))
      .catch(() => setOptions([]));
  }

  const item = "block w-full px-3 py-1.5 text-left text-[12.5px] text-[#18181b] hover:bg-[#f4f4f5]";
  return (
    <div ref={box} className="relative flex items-center gap-1.5 font-sans">
      {linked && <span className="max-w-[220px] truncate text-[11.5px] text-[#6b38fb]">→ Written by {name}</span>}
      <button
        type="button"
        aria-label={linked ? `Sub skill for this section: ${name}` : "Hand this section to a sub skill"}
        title={linked ? `Written by ${name}` : "Hand this section to a sub skill"}
        disabled={busy}
        onClick={() => {
          setOpen((now) => !now);
          setPicking(false);
        }}
        className={`grid h-6 w-6 place-items-center rounded-md ${linked ? "bg-[#f3eeff] text-[#6b38fb]" : "text-[#a1a1aa] hover:bg-[#ececee] hover:text-[#3f3f46]"}`}
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" aria-hidden>
          <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 1 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 1 0 5.66 5.66l1-1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-30 w-64 overflow-hidden rounded-xl border border-hairline bg-white py-1 shadow-[0_8px_24px_rgba(17,17,17,0.12)]">
          {!picking ? (
            <>
              {linked ? (
                <>
                  <a href={`/skills/${encodeURIComponent(linked)}`} target="_blank" rel="noopener noreferrer" className={item} onClick={() => setOpen(false)}>
                    Open {name}
                  </a>
                  <button type="button" className={item} onClick={pick}>
                    Use another skill
                  </button>
                  <button type="button" className={`${item} text-status-author`} onClick={() => void link("")}>
                    Remove sub skill
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className={item} onClick={() => void create()}>
                    Create sub skill for this section
                  </button>
                  <button type="button" className={item} onClick={pick}>
                    Use an existing skill
                  </button>
                </>
              )}
            </>
          ) : (
            <div className="max-h-64 overflow-y-auto">
              <p className="px-3 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-[0.04em] text-faint">Sub skills</p>
              {options === null && <p className="px-3 py-1.5 text-[12.5px] text-muted">Loading…</p>}
              {options?.length === 0 && <p className="px-3 py-1.5 text-[12.5px] text-muted">No sub skills yet. Create one for this section instead.</p>}
              {options?.map((option) => (
                <button key={option.id} type="button" disabled={option.id === linked} className={`${item} disabled:text-muted`} onClick={() => void link(option.id)}>
                  {option.name}
                  {option.draft ? <span className="text-muted"> · your draft</span> : null}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
