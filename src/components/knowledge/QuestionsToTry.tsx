"use client";
import { useEffect, useRef, useState } from "react";
import { overlineClass } from "@/components/ui/classes";
import { knowledgeClient } from "@/lib/knowledge/client";
import type { Schema, ToolResponse } from "@/shared/knowledge/v2/types";

// A short key for the whole loaded library: its size and an FNV-1a hash of
// the sorted IDs, so replacing a document asks again without keying on every ID.
function libraryKey(sortedIds: string[]): string {
  let hash = 0x811c9dc5;
  for (const id of sortedIds) {
    for (const char of `${id}\n`) {
      hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
    }
  }
  return `all:${sortedIds.length}:${(hash >>> 0).toString(36)}`;
}

export function QuestionsToTry({
  documents,
  scope,
  visible,
  onAsk,
}: {
  documents: Schema<"Document">[];
  scope: string[];
  visible: boolean;
  onAsk: (question: string) => void;
}) {
  const cache = useRef(new Map<string, ToolResponse<"suggestions">["questions"]>());
  const loaded = new Set(documents.filter((d) => d.status === "loaded").map((d) => d.doc_id));
  const docIds = [...new Set(scope.filter((id) => loaded.has(id)))].sort();
  const scopeKey = docIds.length
    ? docIds.length === loaded.size
      ? libraryKey(docIds)
      : `some:${JSON.stringify(docIds)}`
    : "empty";
  const [reply, setReply] = useState<{
    key: string;
    questions: ToolResponse<"suggestions">["questions"];
  } | null>(null);
  useEffect(() => {
    if (scopeKey === "empty") return;
    const cached = cache.current.get(scopeKey);
    if (cached) {
      cache.current.delete(scopeKey);
      cache.current.set(scopeKey, cached);
      setReply({ key: scopeKey, questions: cached });
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const input = scopeKey.startsWith("all:") ? {} : { doc_ids: JSON.parse(scopeKey.slice(5)) as string[] };
      void knowledgeClient.call("suggestions", input, { signal: abort.signal }).then(
        (result) => {
          if (abort.signal.aborted) return;
          const questions = result.questions ?? [];
          cache.current.set(scopeKey, questions);
          if (cache.current.size > 50) cache.current.delete(cache.current.keys().next().value!);
          setReply({ key: scopeKey, questions });
        },
        () => {
          if (!abort.signal.aborted) setReply({ key: scopeKey, questions: [] });
        },
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [scopeKey]);
  if (!visible || scopeKey === "empty") return null;
  const questions = reply?.key === scopeKey ? reply.questions : null;
  if (questions === null)
    return (
      <p role="status" className="text-12 text-text-secondary">
        Loading sample questions…
      </p>
    );
  const ids = new Set(
    documents.filter((d) => d.status === "loaded" && scope.includes(d.doc_id)).map((d) => d.source_id),
  );
  const candidates = questions.filter((q) => q.source_ids.every((id) => ids.has(id)));
  const groups = [...new Set(questions.map((q) => q.group))].filter((group) =>
    candidates.some((q) => q.group === group),
  );
  if (!groups.length) return null;
  const limit = groups.length === 1 ? 9 : groups.length === 2 ? 4 : 3;
  return (
    <div className="mt-4">
      <h2 className="text-16 font-semibold text-text-primary">Questions to try</h2>
      <p className="text-12 text-text-secondary">Samples match the documents in your scope.</p>
      {groups.map((group) => (
        <section key={group} aria-label={group} className="mb-4">
          <h3 className={`${overlineClass} mb-2`}>{group}</h3>
          <div className="flex flex-wrap gap-2">
            {candidates
              .filter((q) => q.group === group)
              .slice(0, limit)
              .map((q) => (
                <button type="button" key={q.id} className="suggestion-card" onClick={() => onAsk(q.question)}>
                  {q.question}
                </button>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
