"use client";

import type { SubSkillPackageEntry } from "@/lib/client/backend";
import { packageEntryLabel } from "@/lib/subSkills";

// The sub skill's skill.md as a file, from the browser.
function downloadMarkdown(entry: SubSkillPackageEntry) {
  const blob = new Blob([entry.skill_markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = entry.artifact_name || `${entry.skill_id}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/**
 * Read-only: the sub skills that write an orchestration skill's sections, shown with it to its testers and reviewer,
 * each with its skill.md to read or download. A test document of the orchestration skill writes these sections from
 * them, so testing it tests them.
 */
export function SubSkillPackageCard({ entries, tester = false }: { entries: SubSkillPackageEntry[]; tester?: boolean }) {
  if (!entries.length) return null;
  return (
    <section className="surface-card px-5 py-4">
      <h2 className="card-title mb-1">Sub skills</h2>
      <p className="mb-3 text-[12.5px] leading-5 text-muted">
        {tester
          ? "These sections are written by sub skills. Your test documents of this skill write them from the sub skills below, so testing this skill tests them: read each sub skill's skill.md here and comment on its section in the document."
          : "These sections are written by sub skills, each with its own MVP test and review. One in this skill's package that is not yet approved is published with it."}
      </p>
      <ul className="grid gap-2">
        {entries.map((entry) => (
          <li key={entry.section_id} className="border-t border-hairline pt-2 first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[13px]">
                  <span className="font-medium text-[#111]">{entry.heading}</span> <span className="text-muted">· written by {entry.name}</span>
                </p>
                <p className="text-[12px] text-muted">{packageEntryLabel(entry)}</p>
              </div>
              {entry.skill_markdown && (
                <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => downloadMarkdown(entry)}>
                  Download skill.md
                </button>
              )}
            </div>
            {entry.expectation && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[12px] font-medium text-[#111]">What it writes</summary>
                <p className="mt-1 whitespace-pre-wrap text-[12px] leading-5 text-[#3f3f46]">{entry.expectation}</p>
              </details>
            )}
            {entry.skill_markdown && (
              <details className="mt-1">
                <summary className="cursor-pointer text-[12px] font-medium text-[#111]">{entry.artifact_name || "skill.md"}</summary>
                <pre className="mt-1 max-h-[360px] overflow-auto whitespace-pre-wrap rounded-lg border border-hairline bg-[#fbfbfc] px-3 py-2 font-mono text-[11.5px] leading-5 text-[#3f3f46]">
                  {entry.skill_markdown}
                </pre>
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
