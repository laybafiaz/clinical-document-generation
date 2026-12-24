"use client";

import { backend, type SkillDetail } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";
import { hasSubSkillLinks } from "@/lib/subSkills";

const TYPES = [
  { id: "orchestration", label: "Orchestrator" },
  { id: "sub", label: "Sub skill" },
] as const;

/** In the Skill Studio header: whether the skill writes a whole document (Orchestrator) or one section (Sub skill). */
export function SkillTypeToggle({
  skill,
  editable,
  busy,
  onSaved,
}: {
  skill: SkillDetail;
  editable: boolean;
  busy: boolean;
  onSaved: (skill: SkillDetail) => void;
}) {
  const current = skill.skill_type === "sub" ? "sub" : "orchestration";
  const linked = hasSubSkillLinks(skill.sections);
  const locked = !editable || Boolean(skill.package_of_name);
  const why = skill.package_of_name
    ? `Part of ${skill.package_of_name}, so it is a sub skill.`
    : !editable
      ? "The type is fixed once the skill is sent for testing."
      : linked
        ? "Remove the sub skills from its sections before making it a sub skill."
        : undefined;

  async function choose(type: (typeof TYPES)[number]["id"]) {
    if (type === current || locked) return;
    if (type === "sub" && linked) {
      toast.error("Remove the sub skills from its sections first.");
      return;
    }
    try {
      onSaved(await backend.updateSkill(skill.id, { skill_type: type }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The type could not be saved.");
    }
  }

  return (
    <div className="flex shrink-0 rounded-full border border-hairline bg-[#f6f7f9] p-0.5" role="radiogroup" aria-label="Skill type" title={why}>
      {TYPES.map((type) => {
        const on = current === type.id;
        const blocked = locked || (type.id === "sub" && linked && !on);
        return (
          <button
            key={type.id}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={busy || (blocked && !on)}
            onClick={() => void choose(type.id)}
            className={`rounded-full px-3 py-1 text-[12px] font-medium ${on ? "bg-white text-[#111] shadow-sm" : "text-muted"} disabled:cursor-default`}
          >
            {type.label}
          </button>
        );
      })}
    </div>
  );
}
