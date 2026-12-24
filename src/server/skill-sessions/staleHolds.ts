// A held change whose "from" no longer matches the skill (another hold on the same field was applied since, or the
// colleague changed it by hand) no longer applies: accepting it would record a change from a value the skill does not
// have. Such a hold is not open: it is recorded as lapsed, with the value the field has now (`now`), so its card says
// so (components/SkillTurnCards.tsx), and a card that names it is refused (chat.ts answerPending).
import type { SkillRecord, TurnPendingConfirmation } from "../../shared/api/skills";
import { HttpError } from "../errors";
import { creatorFiles } from "../skills/workspace";

// The fields whose current value the record holds directly. A section change is checked against its section by the
// change itself when applied (confirm.ts applyChange).
const CURRENT: Record<string, (skill: SkillRecord) => string> = {
  document_type: (skill) => skill.document_type,
  name: (skill) => skill.name,
  description: (skill) => skill.description,
  restrict_sources: (skill) => String(Boolean(skill.restrict_sources)),
  template: (skill) => creatorFiles(skill).find((item) => item.kind === "template")?.name ?? "",
};

const LABEL: Record<string, string> = { document_type: "document type", name: "name", description: "purpose", restrict_sources: "source setting", template: "template" };

// The field's value now, when the hold was made from another one; null when the hold still applies.
export function staleValue(skill: SkillRecord, change: Pick<TurnPendingConfirmation, "field" | "from">): string | null {
  const current = CURRENT[change.field];
  if (!current) return null;
  const now = current(skill).trim();
  return now === change.from.trim() ? null : now;
}

// Marks each open hold that no longer applies as lapsed, with the field's value now, and returns the ids of every hold
// lapsed for that reason, now or on an earlier turn.
export function lapseStaleHolds(skill: SkillRecord, holds: readonly TurnPendingConfirmation[]): Set<string> {
  for (const hold of holds) {
    if (hold.status !== "open") continue;
    const now = staleValue(skill, hold);
    if (now === null) continue;
    hold.status = "lapsed";
    hold.now = now;
  }
  return new Set(holds.filter((hold) => hold.status === "lapsed" && hold.now !== undefined).map((hold) => hold.id));
}

// The refusal of a card answer that names only holds that no longer apply. The turn stores the holds it lapsed before
// it lets this go (chat.ts runUserTurn), so the card does not keep its Yes.
export class StaleHoldRefusal extends HttpError {}

// Refuses a card answer that names only holds that no longer apply, saying why.
export function requireCurrent(named: readonly string[], lapsed: ReadonlySet<string>, holds: readonly TurnPendingConfirmation[]): void {
  if (!named.length || !named.every((id) => lapsed.has(id))) return;
  const hold = holds.find((item) => item.id === named[0]);
  const label = LABEL[hold?.field ?? ""] ?? "field";
  const now = String(hold?.now ?? "");
  throw new StaleHoldRefusal(409, "proposal_not_open", `That change no longer applies: the ${label} changed since it was proposed${now ? ` and is now "${now}"` : ""}. Send a message instead.`);
}
