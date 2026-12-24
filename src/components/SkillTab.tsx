"use client";

import type { Skill } from "@/lib/types";

// The skill a document follows, to read. It is changed only in Skill Studio,
// never from a document.
export function SkillTab({ skill }: { skill: Skill }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-hairline px-4 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="eyebrow">Skill source</span>
          <span className="id-chip">
            {skill.id} · v{skill.version}
          </span>
        </div>
        <p className="mt-1 font-mono text-[10.5px] leading-relaxed text-muted">
          seeded from historical documents - SMEs validate, they don&apos;t map
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
        <textarea
          className="field field-mono min-h-0 flex-1 resize-none"
          value={skill.raw}
          spellCheck={false}
          readOnly
          aria-label="Skill markdown source"
        />
      </div>

      <p className="border-t border-hairline p-4 text-[12px] leading-relaxed text-muted">
        To change what a section says in this document, use the Chat tab.
      </p>
    </div>
  );
}
