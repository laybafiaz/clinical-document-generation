"use client";

import { answerLine, OPTION_LABELS, type Decision, type DecisionOptionId } from "@/lib/decisions";

export interface Choice {
  option: DecisionOptionId;
  value: string;
}

// One decision: its number and heading, the reason in plain words, the evidence beside it, and its options. The
// default is labelled, never chosen for the author. Plain on purpose, to be restyled.
export function DecisionItem({
  decision,
  choice,
  disabled,
  onChoose,
}: {
  decision: Decision;
  choice: Choice | undefined;
  disabled?: boolean;
  onChoose: (choice: Choice | undefined) => void;
}) {
  const name = `decision-${decision.number}`;
  const { evidence } = decision;
  const settled = decision.answer;
  return (
    <li className="mb-5" data-decision-number={decision.number} data-section-id={decision.sectionId}>
      <p className="text-[13.5px] font-semibold">
        {decision.number}. {decision.heading}
      </p>
      <p className="text-[12.5px] leading-snug">{decision.reasonText}</p>
      {decision.detail && <p className="text-[12px] leading-snug text-muted">The draft says: {decision.detail}</p>}
      {settled && (
        <p className="text-[12px] leading-snug text-muted">
          Answered: {answerLine(settled.option, settled.value)} ({settled.answeredBy}, {settled.answeredAt.slice(0, 10)})
        </p>
      )}
      {decision.previous && (
        <p className="text-[12px] leading-snug text-muted">
          Asked again after a redraft. Last time: {answerLine(decision.previous.option, decision.previous.value)}
        </p>
      )}

      <details className="mt-1 text-[12px]">
        <summary>Evidence</summary>
        {evidence.citations.length > 0 ? (
          <ul className="ml-4 list-disc">
            {evidence.citations.map((citation) => (
              <li key={`${citation.sourceId}|${citation.locator}`}>
                {citation.sourceId}: {citation.locator}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No citations.</p>
        )}
        {evidence.excerpts.length > 0 && (
          <ul className="ml-4 list-disc">
            {evidence.excerpts.map((excerpt, index) => (
              <li key={index}>{excerpt}</li>
            ))}
          </ul>
        )}
        <p className="text-muted">
          Sources considered: {evidence.sectionSources.length ? `the section's (${evidence.sectionSources.join(", ")}); ` : ""}
          {"the document's"} ({evidence.documentSources.length ? evidence.documentSources.join(", ") : "none"})
        </p>
        {decision.note && <p className="text-muted">Note: {decision.note}</p>}
      </details>

      {/* An answered decision takes no other answer until a redraft leaves the same question (the route says so too). */}
      <fieldset className="mt-2" disabled={disabled || !decision.open}>
        <legend className="sr-only">Options for decision {decision.number}</legend>
        {decision.options.map((option) => {
          const id = `${name}-${option.id}`;
          return (
            <div key={option.id} className="mb-1">
              <input
                type="radio"
                id={id}
                name={name}
                checked={choice?.option === option.id}
                onChange={() => onChoose({ option: option.id, value: choice?.value ?? "" })}
              />{" "}
              <label htmlFor={id} className="text-[12.5px]">
                {option.label}
                {decision.default === option.id ? " (default)" : ""}
              </label>
              <span className="ml-2 text-[11.5px] text-muted">{option.effect}</span>
              {option.href && (
                <a className="ml-2 text-[12px] underline" href={option.href} target="_blank" rel="noreferrer">
                  Open the Content Library
                </a>
              )}
              {option.needsValue && choice?.option === option.id && (
                <textarea
                  aria-label={`${OPTION_LABELS.supply_value} for decision ${decision.number}`}
                  className="field mt-1 w-full"
                  rows={2}
                  maxLength={4000}
                  value={choice.value}
                  onChange={(event) => onChoose({ option: option.id, value: event.target.value })}
                />
              )}
            </div>
          );
        })}
        {choice && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChoose(undefined)}>
            Clear
          </button>
        )}
      </fieldset>
    </li>
  );
}
