"use client";

import { reasonLines, type QuestionItem } from "@/lib/questions";

// One question: what is asked, why (the sections it fills or decides), and a text box for the answer. Plain on
// purpose, to be restyled into the creation flow.
export function QuestionField({
  item,
  value,
  disabled,
  onChange,
  onSkip,
}: {
  item: QuestionItem;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onSkip?: () => void;
}) {
  const id = `question-${item.kind}-${item.key}`;
  return (
    <div className="mb-5" data-question-key={item.key}>
      <label className="field-label" htmlFor={id}>
        {item.question}
      </label>
      {reasonLines(item).map((line) => (
        <p key={line} className="mb-1 text-[12px] leading-snug text-muted">
          {line}
        </p>
      ))}
      <textarea
        id={id}
        className="field mt-1 w-full"
        rows={2}
        maxLength={4000}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {onSkip && (
        <button type="button" className="btn btn-ghost btn-sm mt-1" disabled={disabled} onClick={onSkip}>
          Skip
        </button>
      )}
    </div>
  );
}
