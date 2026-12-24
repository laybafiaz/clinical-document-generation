"use client";

// SSE reader for POST /api/documents/[id]/generate. Framing/parsing lives in
// ./sse (shared with the expand call):
//
//   event: unit-start   data: {"sectionId":"..."}
//   event: delta        data: {"sectionId":"...","text":"..."}   (live section only)
//   event: unit         data: {<full Unit JSON>}
//   event: done         data: {"docId":"..."}
//   event: error        data: {"message":"...","nextSectionId":"..."?}   (nextSectionId: where a stop left off)
//   event: agents       data: {"type":"run"|"unit"|"done"|"stop",...}   (with the agents: ids and counts only)

import { useCallback, useEffect, useRef, useState } from "react";
import type { Unit } from "@/lib/types";
import { AGENT_ACTIVITY_EVENT, readActivity, type AgentActivity } from "@/shared/api/agentActivity";
import { postSse, readSseStream } from "./sse";

export interface GenerateStreamArgs {
  docId: string;
  sectionIds: string[];
  liveSectionId?: string;
  regenerate?: boolean;
}

export interface GenerateStreamCallbacks {
  onUnitStart?: (sectionId: string) => void;
  onUnit?: (unit: Unit) => void;
  onDone?: (docId: string) => void;
  onError?: (message: string, nextSectionId?: string) => void;
  // The document agents' progress, for the "How it's built" view. A frame that does not parse is dropped.
  onAgents?: (activity: AgentActivity) => void;
}

export function useGenerateStream(callbacks: GenerateStreamCallbacks = {}) {
  // Keep the latest callbacks without re-creating `start`.
  const cbRef = useRef(callbacks);
  useEffect(() => {
    cbRef.current = callbacks;
  });

  // Accumulated live text per sectionId; cleared when the final unit lands.
  const [streaming, setStreaming] = useState<Record<string, string>>({});
  const [active, setActive] = useState(false);
  const [done, setDone] = useState(false);

  // Resolves true when the stream ends with `done` and no `error`, so a caller can keep what it asked for when a
  // generation fails or stops.
  const start = useCallback(async (args: GenerateStreamArgs): Promise<boolean> => {
    let finished = false;
    let failed = false;
    setDone(false);
    setActive(true);
    setStreaming({});

    function handleFrame(event: string, data: unknown) {
      switch (event) {
        case "unit-start": {
          const { sectionId } = data as { sectionId: string };
          cbRef.current.onUnitStart?.(sectionId);
          break;
        }
        case "delta": {
          const { sectionId, text } = data as { sectionId: string; text: string };
          setStreaming((prev) => ({
            ...prev,
            [sectionId]: (prev[sectionId] ?? "") + text,
          }));
          break;
        }
        case "unit": {
          const unit = data as Unit;
          setStreaming((prev) => {
            if (!(unit.sectionId in prev)) return prev;
            const next = { ...prev };
            delete next[unit.sectionId];
            return next;
          });
          cbRef.current.onUnit?.(unit);
          break;
        }
        case "done": {
          finished = true;
          setDone(true);
          cbRef.current.onDone?.((data as { docId: string }).docId);
          break;
        }
        case AGENT_ACTIVITY_EVENT: {
          const activity = readActivity(data);
          if (activity) cbRef.current.onAgents?.(activity);
          break;
        }
        case "error": {
          failed = true;
          const { message, nextSectionId } = data as { message?: string; nextSectionId?: string };
          cbRef.current.onError?.(message || "Generation failed.", nextSectionId);
          break;
        }
      }
    }

    try {
      const res = await postSse(
        `/api/documents/${encodeURIComponent(args.docId)}/generate`,
        {
          sectionIds: args.sectionIds,
          ...(args.liveSectionId ? { liveSectionId: args.liveSectionId } : {}),
          ...(args.regenerate ? { regenerate: true } : {}),
        }
      );
      await readSseStream(res, handleFrame);
    } catch (err) {
      failed = true;
      cbRef.current.onError?.(err instanceof Error ? err.message : String(err));
    } finally {
      setActive(false);
    }
    return finished && !failed;
  }, []);

  return { start, streaming, active, done };
}
