// The browser's calls to the questions and answers routes (app/api/documents/[id]/questions and answers).

import type { AnswerChange, QuestionsView } from "@/lib/questions";

export interface SavedQuestions extends QuestionsView {
  affectedSections: string[];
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

export async function getQuestions(docId: string): Promise<QuestionsView> {
  const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/questions`);
  if (!res.ok) throw await failure(res);
  return (await res.json()) as QuestionsView;
}

export async function putAnswers(docId: string, change: AnswerChange): Promise<SavedQuestions> {
  const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/answers`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as SavedQuestions;
}
