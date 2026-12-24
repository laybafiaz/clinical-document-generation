"use client";
import { countLabel } from "@/lib/knowledge/labels";
import { FeedbackControls } from "../FeedbackControls";
import { useState } from "react";
import type { SourceChunk } from "@/shared/knowledge/v2/model";
import { toast } from "@/lib/client/toast";
import { buttonClass, fieldClass } from "@/components/ui/classes";
export function ChunkList({ chunks }: { chunks: SourceChunk[] }) {
  const [kind, setKind] = useState(""),
    [page, setPage] = useState(0);
  const filtered = chunks.filter((c) => !kind || c.kind === kind),
    count = Math.max(1, Math.ceil(filtered.length / 50)),
    at = Math.min(page, count - 1);
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Copied source text.");
    } catch {
      toast.error("Could not copy source text.");
    }
  };
  return (
    <div>
      <label>
        Kind{" "}
        <select
          className={fieldClass}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setPage(0);
          }}
        >
          <option value="">All</option>
          {["section", "table", "figure"].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </label>
      {filtered.slice(at * 50, at * 50 + 50).map((chunk) => (
        <details key={chunk.chunk_id} className="knowledge-chunk">
          <summary>
            {chunk.kind} · page {chunk.page_start} · {chunk.chunk_id}
          </summary>
          <FeedbackControls target={{ kind: "chunk", id: chunk.chunk_id }} label="Source chunk" />
          <pre>{chunk.text}</pre>
          <button className={buttonClass("ghost", "sm")} onClick={() => void copy(chunk.text)}>
            Copy text
          </button>
          <p>Embedding model / dimensions: Not reported</p>
          <details>
            <summary>Stored embedding input</summary>
            <pre>{typeof chunk.notes?.embedding_input === "string" ? chunk.notes.embedding_input : "Not reported"}</pre>
          </details>
          <details>
            <summary>HTML source</summary>
            <pre>{chunk.html || "Not reported"}</pre>
            <button onClick={() => void copy(chunk.html || "")}>Copy HTML</button>
          </details>
        </details>
      ))}
      <p>
        {countLabel(filtered.length, "chunk")} · page {at + 1} of {count}
      </p>
      <button disabled={at === 0} onClick={() => setPage(at - 1)}>
        Previous chunks
      </button>
      <button disabled={at >= count - 1} onClick={() => setPage(at + 1)}>
        Next chunks
      </button>
    </div>
  );
}
