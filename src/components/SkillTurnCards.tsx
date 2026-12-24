"use client";

// The cards under a Builder reply: each proposal it makes, each change it holds for a yes, a choice between holds
// that disagree, and the questions the skill would put to its author. On the latest reply an open entry takes an
// answer, posted as the chat's accept or decline ids with no text (skill-sessions/chat.ts answerPending); on an
// older reply, or once answered, each shows its state in one quiet line.
import type { TurnPendingConfirmation, TurnSuggestion } from "@/shared/api/skills";
import {
  answerable,
  fieldLabel,
  hasCards,
  noLongerApplies,
  promptText,
  stateText,
  turnCards,
  valueText,
  type CardAnswer,
} from "@/components/turnCards";

interface CardProps {
  latest: boolean;
  busy: boolean;
  onAnswer: (answer: CardAnswer) => void;
}

function State({ status, latest }: { status?: string; latest: boolean }) {
  const text = stateText(status, latest);
  return text ? <span className="text-[11px] font-medium text-muted">{text}</span> : null;
}

function Actions({ busy, accept, decline }: { busy: boolean; accept: { label: string; onClick: () => void }; decline: { label: string; onClick: () => void } }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      <button type="button" className="btn btn-primary" disabled={busy} onClick={accept.onClick}>
        {accept.label}
      </button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={decline.onClick}>
        {decline.label}
      </button>
    </div>
  );
}

const CARD = "rounded-xl border border-hairline bg-white px-3 py-2.5";
const QUIET = "flex flex-wrap items-baseline gap-2 px-1 text-[12px] leading-5 text-[#52525b]";

function SuggestionCard({ item, latest, busy, onAnswer }: CardProps & { item: TurnSuggestion }) {
  if (!answerable(item, latest)) {
    return (
      <li className={QUIET} data-card="suggestion" data-status={item.status}>
        <span>{item.proposal}</span>
        <State status={item.status} latest={latest} />
      </li>
    );
  }
  return (
    <li className={CARD} data-card="suggestion" data-status="open" role="group" aria-label={`Proposal: ${item.proposal}`}>
      <p className="text-[13px] font-medium leading-5 text-[#111]">{item.proposal}</p>
      {item.outline.length > 0 && (
        <ol className="mt-1 list-decimal pl-5 text-[12px] leading-5 text-[#3f3f46]">
          {item.outline.map((name) => <li key={name}>{name}</li>)}
        </ol>
      )}
      {item.reason && <p className="mt-1 text-[12px] leading-5 text-[#3f3f46]">{item.reason}</p>}
      {item.evidence_ref && <p className="mt-0.5 text-[11px] leading-4 text-muted">From {item.evidence_ref}</p>}
      <Actions busy={busy} accept={{ label: "Accept", onClick: () => onAnswer({ accept: [item.id] }) }} decline={{ label: "Not now", onClick: () => onAnswer({ decline: [item.id] }) }} />
    </li>
  );
}

function ChangeLine({ change }: { change: TurnPendingConfirmation }) {
  const to = change.field === "remove_section" ? change.section : valueText(change.field, change.to);
  const from = change.field === "remove_section" ? "" : valueText(change.field, change.from);
  return (
    <p className="text-[13px] leading-5 text-[#111]">
      <span className="font-medium">{fieldLabel(change)}</span>
      {": "}
      {from && (
        <>
          <span className="text-[#52525b]">{from}</span>
          <span aria-hidden> → </span>
          <span className="sr-only">to </span>
        </>
      )}
      <span>{to}</span>
    </p>
  );
}

function ConfirmationCard({ change, latest, busy, onAnswer }: CardProps & { change: TurnPendingConfirmation }) {
  if (!answerable(change, latest)) {
    return (
      <li className={QUIET} data-card="confirmation" data-status={change.status}>
        <ChangeLine change={change} />
        {change.now !== undefined ? <span className="text-[11px] font-medium text-muted">{noLongerApplies(change)}</span> : <State status={change.status} latest={latest} />}
      </li>
    );
  }
  return (
    <li className={CARD} data-card="confirmation" data-status="open" role="group" aria-label={`Change to confirm: ${fieldLabel(change)}`}>
      <ChangeLine change={change} />
      {change.reason && <p className="mt-1 text-[12px] leading-5 text-[#3f3f46]">{change.reason}</p>}
      <Actions busy={busy} accept={{ label: "Yes", onClick: () => onAnswer({ accept: [change.id] }) }} decline={{ label: "No", onClick: () => onAnswer({ decline: [change.id] }) }} />
    </li>
  );
}

// Holds that disagree on one field: the colleague takes one of them, or neither.
function ChoiceCard({ group, busy, onAnswer }: Omit<CardProps, "latest"> & { group: TurnPendingConfirmation[] }) {
  const label = fieldLabel(group[0]);
  const current = valueText(group[0].field, group[0].from);
  return (
    <li className={CARD} data-card="choice" role="group" aria-label={`Choose: ${label}`}>
      <p className="text-[13px] font-medium leading-5 text-[#111]">Choose one: {label}</p>
      {current && <p className="mt-0.5 text-[12px] leading-5 text-[#52525b]">Now: {current}</p>}
      <ul className="mt-2 flex flex-col gap-1.5">
        {group.map((change) => (
          <li key={change.id} className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onAnswer({ accept: [change.id] })}>
              Use {valueText(change.field, change.to)}
            </button>
            {change.reason && <span className="text-[12px] leading-5 text-[#3f3f46]">{change.reason}</span>}
          </li>
        ))}
      </ul>
      <button type="button" className="btn btn-secondary mt-2" disabled={busy} onClick={() => onAnswer({ decline: group.map((change) => change.id) })}>
        Keep it as it is
      </button>
    </li>
  );
}

// The questions the skill would put to its author, answered together.
function PromptsCard({ prompts, latest, busy, onAnswer }: CardProps & { prompts: TurnPendingConfirmation[] }) {
  const open = prompts.filter((change) => answerable(change, latest));
  const ids = open.map((change) => change.id);
  return (
    <li className={open.length ? CARD : "px-1"} data-card="prompts" role="group" aria-label="Questions the skill will ask the author">
      <p className={open.length ? "text-[13px] font-medium leading-5 text-[#111]" : "text-[12px] leading-5 text-[#52525b]"}>The skill will ask the author:</p>
      <ul className="mt-1 flex flex-col gap-1">
        {prompts.map((change) => {
          const { where, question } = promptText(change);
          return (
            <li key={change.id} className="flex flex-wrap items-baseline gap-2 text-[12px] leading-5 text-[#3f3f46]" data-status={change.status}>
              <span>
                <span className="font-medium">{where}:</span> {question}
              </span>
              <State status={change.status} latest={latest} />
            </li>
          );
        })}
      </ul>
      {open.length > 0 && <Actions busy={busy} accept={{ label: "Accept", onClick: () => onAnswer({ accept: ids }) }} decline={{ label: "Not now", onClick: () => onAnswer({ decline: ids }) }} />}
    </li>
  );
}

export function SkillTurnCards({ message, latest, busy, onAnswer }: CardProps & { message: { suggestions?: TurnSuggestion[]; pending_confirmations?: TurnPendingConfirmation[] } }) {
  const cards = turnCards(message, latest);
  if (!hasCards(cards)) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label={latest ? "Proposals to answer" : "Earlier proposals"}>
      {cards.choices.map((group) => <ChoiceCard key={group[0].id} group={group} busy={busy} onAnswer={onAnswer} />)}
      {cards.confirmations.map((change) => <ConfirmationCard key={change.id} change={change} latest={latest} busy={busy} onAnswer={onAnswer} />)}
      {cards.suggestions.map((item) => <SuggestionCard key={item.id} item={item} latest={latest} busy={busy} onAnswer={onAnswer} />)}
      {cards.prompts.length > 0 && <PromptsCard prompts={cards.prompts} latest={latest} busy={busy} onAnswer={onAnswer} />}
    </ul>
  );
}
