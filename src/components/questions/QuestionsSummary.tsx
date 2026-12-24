"use client";

import type { QuestionsView } from "@/lib/questions";
import { allItems, draftKey } from "./answerDrafts";

// Every question with the author's answer, or that it was skipped or is still unanswered.
export function QuestionsSummary({ view }: { view: Pick<QuestionsView, "inputs" | "structuring"> }) {
  return (
    <dl className="text-[13px]">
      {allItems(view).map((item) => (
        <div key={draftKey(item)} className="mb-3">
          <dt className="font-medium">{item.question}</dt>
          <dd className={item.answer === null ? "text-muted" : "whitespace-pre-wrap"}>
            {item.answer ?? (item.skipped ? "Skipped" : "Not answered")}
          </dd>
        </div>
      ))}
    </dl>
  );
}
