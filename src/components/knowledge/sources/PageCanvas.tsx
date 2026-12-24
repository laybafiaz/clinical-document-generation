"use client";
import { useEffect, useState, useRef } from "react";
import { knowledgeClient, sourcePageUrl } from "@/lib/knowledge/client";
import { boxPercent, validGeometry } from "@/lib/knowledge/proof";
import { cachedProof, cachedSourceImage } from "@/lib/knowledge/prefetch";
import type { SourcePage } from "@/shared/knowledge/v2/model";
import { Modal } from "@/components/ui/Modal";
import { buttonClass } from "@/components/ui/classes";
export function PageCanvas({
  docId,
  page,
  passage = "",
  revision = null,
}: {
  docId: string;
  page: number;
  passage?: string;
  revision?: string | null;
}) {
  const key = JSON.stringify([docId, revision, page, passage]);
  const [state, setState] = useState<{ key: string; reply: SourcePage | null; error: boolean }>({
    key: "",
    reply: null,
    error: false,
  });
  const [zoom, setZoom] = useState(100),
    [full, setFull] = useState(false),
    [imageState, setImageState] = useState<{ key: string; error: boolean }>({ key: "", error: false });
  const firstBox = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const abort = new AbortController();
    const cached = cachedProof(docId, revision, page, passage);
    void (
      cached
        ? Promise.resolve(cached)
        : knowledgeClient.call(
            "page",
            { doc_id: docId, page, ...(passage ? { passage } : {}) },
            { signal: abort.signal },
          )
    )
      .then((reply) => {
        if (reply.doc_id !== docId || reply.page !== page || !validGeometry(reply))
          throw new Error("Invalid proof geometry");
        if (!abort.signal.aborted) setState({ key, reply, error: false });
      })
      .catch(() => {
        if (!abort.signal.aborted) setState({ key, reply: null, error: true });
      });
    return () => abort.abort();
  }, [key, docId, revision, page, passage]);
  const reply = state.key === key ? state.reply : null,
    boxes = reply && passage && reply.matched >= 0.6 ? reply.boxes : [];
  const canvas = (
    <div
      className="knowledge-canvas-frame"
      style={{ width: `${zoom}%`, aspectRatio: reply ? `${reply.width_pt}/${reply.height_pt}` : "3/4" }}
    >
      <img
        src={cachedSourceImage(docId, revision, page) || sourcePageUrl(docId, page)}
        alt={`Printed source page ${page}`}
        onLoad={() => {
          setImageState({ key, error: false });
          firstBox.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        }}
        onError={() => setImageState({ key, error: true })}
      />
      {boxes.map(([x0, y0, x1, y1], i) => {
        const b = boxPercent({ x0, y0, x1, y1 }, reply!.width_pt, reply!.height_pt);
        return (
          <span
            key={`${key}:${i}`}
            ref={i === 0 ? firstBox : undefined}
            data-testid="proof-box"
            data-page={page}
            className="knowledge-proof-box"
            style={{ left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%` }}
          />
        );
      })}
    </div>
  );
  return (
    <div className="knowledge-canvas">
      <div className="knowledge-canvas-tools">
        <button className={buttonClass("ghost", "sm")} onClick={() => setZoom(100)}>
          Fit width
        </button>
        {[150, 200].map((value) => (
          <button
            className={buttonClass("ghost", "sm")}
            key={value}
            onClick={() => {
              setZoom(value);
              requestAnimationFrame(() => firstBox.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
            }}
          >
            {value}%
          </button>
        ))}
        <button className={buttonClass("secondary", "sm")} onClick={() => setFull(true)}>
          Full page
        </button>
      </div>
      <p className="knowledge-proof-status" role="status">
        {state.key !== key
          ? "Loading page proof…"
          : state.error
            ? "Page proof is unavailable."
            : !passage
              ? "Select a printed passage to highlight."
              : boxes.length
                ? `${Math.round((reply?.matched || 0) * 100)}% passage matched`
                : "No passage highlight found"}
      </p>
      {imageState.key === key && imageState.error ? <p role="alert">Source page image is unavailable.</p> : canvas}
      <Modal open={full} title={`Source page ${page}`} onClose={() => setFull(false)}>
        <img
          src={cachedSourceImage(docId, revision, page) || sourcePageUrl(docId, page)}
          alt={`Full source page ${page}`}
          style={{ maxHeight: "80vh", maxWidth: "100%" }}
        />
      </Modal>
    </div>
  );
}
