"use client";

import { useEffect, useState } from "react";
import { KnowledgeError, knowledgeClient } from "@/lib/knowledge/client";
import { libraryNotice, loadedSources, sourceDetail, sourcesLegend, toggleSource } from "@/lib/librarySources";
import { sourceTitle, type SourceDocument } from "@/shared/knowledge/v2/model";

/** The Library documents a new document draws on. Only listed documents can be chosen. */
export function LibrarySourcePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: string[];
  onChange: (sourceIds: string[]) => void;
  disabled?: boolean;
}) {
  const [library, setLibrary] = useState<SourceDocument[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // No search service at all (the offline demo), as against a Library that failed to load.
  const [unconfigured, setUnconfigured] = useState(false);

  useEffect(() => {
    let alive = true;
    knowledgeClient
      .call("documents", {})
      .then((list) => {
        if (alive) setLibrary(loadedSources(list.documents));
      })
      .catch((err) => {
        if (!alive) return;
        setLibrary([]);
        if (err instanceof KnowledgeError && err.code === "search_not_configured") setUnconfigured(true);
        else setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  const notice = libraryNotice(library, error);

  return (
    <fieldset className="grid gap-1.5" disabled={disabled}>
      <legend className="mb-1 text-[12px] font-medium text-muted">{sourcesLegend(value)}</legend>
      {unconfigured ? (
        // No search service (the offline demo): there is no Library to choose from.
        <p className="text-[13px] text-muted">
          No Library is connected, so each section is drafted from the bundled sample sources its skill names.
        </p>
      ) : notice ? (
        <p className="text-[13px] text-muted">{notice}</p>
      ) : (
        <ul className="grid max-h-[240px] gap-1 overflow-y-auto rounded-lg border border-hairline p-2">
          {(library ?? []).map((doc) => (
            <li key={doc.doc_id}>
              <label className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-[13px] text-[#111] hover:bg-[#f6f7f9]">
                <input
                  type="checkbox"
                  className="mt-[3px]"
                  checked={value.includes(doc.doc_id)}
                  onChange={() => onChange(toggleSource(value, doc.doc_id))}
                />
                <span className="grid">
                  <span>{sourceTitle(doc)}</span>
                  {sourceDetail(doc) && <span className="text-[11.5px] text-muted">{sourceDetail(doc)}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {!unconfigured && (
        <p className="text-[12px] text-muted">
          The document agents write each section from the Library documents chosen here. Without any, every section
          comes back for an author to write.
        </p>
      )}
    </fieldset>
  );
}
