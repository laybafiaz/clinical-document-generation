"use client";
import { useRef, useState } from "react";
import { sourceFigureUrl } from "@/lib/knowledge/client";
import { figureName } from "@/lib/knowledge/figures";
import { Popover } from "@/components/ui/Popover";
import { Modal } from "@/components/ui/Modal";
import { buttonClass } from "@/components/ui/classes";
export function FigureImage({
  docId,
  name,
  description = "Description not reported",
}: {
  docId: string;
  name: string;
  description?: string;
}) {
  const [caption, setCaption] = useState(false),
    [full, setFull] = useState(false),
    [error, setError] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const safe = figureName(name);
  if (!safe) return <p>Source image reference is unavailable.</p>;
  return (
    <figure className="knowledge-figure">
      {error ? (
        <p>Source image is unavailable.</p>
      ) : (
        <button type="button" aria-label="Open full-size figure" onClick={() => setFull(true)}>
          <img src={sourceFigureUrl(docId, safe)} alt="Printed source figure" onError={() => setError(true)} />
        </button>
      )}
      <button ref={anchor} className={buttonClass("ghost", "sm")} onClick={() => setCaption(true)}>
        Image description (engine, not citable)
      </button>
      <Popover
        open={caption}
        anchorRef={anchor}
        title="Image description (engine, not citable)"
        onClose={() => setCaption(false)}
      >
        <p>{description}</p>
      </Popover>
      <Modal open={full} title="Printed source figure" onClose={() => setFull(false)}>
        <img src={sourceFigureUrl(docId, safe)} alt="Full-size printed source figure" />
      </Modal>
    </figure>
  );
}
