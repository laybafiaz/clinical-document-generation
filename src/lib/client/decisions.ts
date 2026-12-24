// The browser's calls to the decisions route (app/api/documents/[id]/decisions).

import type { DecisionOptionId, DecisionsView } from "@/lib/decisions";

export interface DecisionAnswerBody {
  number?: number;
  sectionId?: string;
  option: DecisionOptionId;
  value?: string;
}

export interface AppliedDecisionsResponse {
  applied: { number: number; sectionId: string; heading: string; option: DecisionOptionId; label: string; value?: string }[];
  unread: { number?: number; sectionId?: string; reason: string; message: string }[];
  regenerate: string[];
  decisions: DecisionsView;
}

// The message of either error shape the document routes return: {error: "text"} or {error: {code, message}}.
async function failure(res: Response): Promise<Error> {
  try {
    const body = (await res.json()) as { error?: string | { message?: string } };
    const message = typeof body.error === "string" ? body.error : body.error?.message;
    if (message) return new Error(message);
  } catch {
    // not JSON: keep the status
  }
  return new Error(`Request failed (${res.status})`);
}

export async function getDecisions(docId: string): Promise<DecisionsView> {
  const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/decisions`);
  if (!res.ok) throw await failure(res);
  return (await res.json()) as DecisionsView;
}

export async function postDecisions(docId: string, answers: DecisionAnswerBody[]): Promise<AppliedDecisionsResponse> {
  const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/decisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ answers }),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as AppliedDecisionsResponse;
}
