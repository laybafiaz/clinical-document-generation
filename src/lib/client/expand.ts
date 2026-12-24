"use client";

import type { ExpandEvidence } from "./documentChat";
import { postSse, readSseStream } from "./sse";

export interface ExpandResult {
  contentMd: string;
  note?: string;
  // True when the offline mock model wrote it: it restates the request rather than drafting.
  mock?: boolean;
}

export interface ExpandInput {
  notes: string;
  // The section's current text, sent as its own block for the model to revise.
  currentDraft?: string;
  // Library excerpts chosen by the author; when present they are the only sources.
  evidence?: ExpandEvidence[];
}

// POST /api/units/{unitId}/expand: streams a draft for the section from the
// author's notes. Saves nothing; the caller saves it through /action.
export async function streamExpand(
  unitId: string,
  input: ExpandInput,
  onText: (textSoFar: string) => void
): Promise<ExpandResult> {
  const res = await postSse(`/api/units/${encodeURIComponent(unitId)}/expand`, input);
  const out: { final: ExpandResult | null; failure: string | null } = { final: null, failure: null };
  let streamed = "";
  await readSseStream(res, (event, data) => {
    if (event === "delta") {
      streamed += (data as { text: string }).text;
      onText(streamed);
    } else if (event === "expanded") {
      out.final = data as ExpandResult;
    } else if (event === "error") {
      out.failure = (data as { message?: string }).message || "The draft could not be written.";
    }
  });
  if (out.failure) throw new Error(out.failure);
  return out.final ?? { contentMd: streamed };
}
