"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { PageCanvas } from "@/components/knowledge/sources/PageCanvas";

export interface GroundContext {
  heading: string; // the section being grounded
  excerpt: string; // the passage chosen / matched
  locator: string; // where it sits, e.g. "FDA Review p.4"
}

export interface PdfPanelProps {
  assetId: string;
  title: string;
  initialPage?: number;
  initialQuery?: string; // pre-run this search (e.g. the grounding query)
  context?: GroundContext; // when present, the left rail leads with the relationship
  onClose: () => void;
}

export function PdfPanel({ assetId, title, initialPage = 1, context, onClose }: PdfPanelProps) {
  const [page, setPage] = useState(initialPage);
  return (
    <Modal open title={title} onClose={onClose}>
      {context && (
        <p>
          {context.heading} · {context.locator}
        </p>
      )}
      <div className="flex gap-2">
        <button disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
          Previous page
        </button>
        <span>Page {page}</span>
        <button onClick={() => setPage((value) => value + 1)}>Next page</button>
      </div>
      <PageCanvas docId={assetId} page={page} passage={context?.excerpt} />
    </Modal>
  );
}
