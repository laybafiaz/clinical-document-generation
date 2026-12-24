// The words the intake checklist shows (components/SkillIntakeChecklist.tsx). Labels, questions and "why it matters"
// come from the server (lib/intake.ts); only the chip and the source wording live here.
import { allowedDecisions } from "@/lib/intake";
import type { IntakeDecisionKind, IntakeItem, IntakeStatus } from "@/shared/api/skills";

export const STATUS_TEXT: Record<IntakeStatus, string> = {
  unsatisfied: "Needed",
  proposed: "Proposed",
  satisfied: "Done",
  declined: "Left out",
  not_applicable: "Does not apply",
};

export function statusText(status: IntakeStatus): string {
  return STATUS_TEXT[status];
}

// "files:Template.docx|Example.docx" names the files an item was read from.
function fileNames(ref: string): string {
  return ref.startsWith("files:") ? ref.slice("files:".length).split("|").filter(Boolean).join(", ") : "";
}

export function sourceText(item: Pick<IntakeItem, "source" | "evidence_ref">): string {
  switch (item.source) {
    case "user_turn": return "from your message";
    case "record": return "in the skill so far";
    case "file": return `from ${fileNames(item.evidence_ref) || "an uploaded file"}`;
    case "metadata": return "from the file's properties";
    case "template": return "from the template";
    case "decision": return "your decision";
    case "default": return "standard rules";
    default: return "";
  }
}

export function holdsSubmission(item: Pick<IntakeItem, "required">): boolean {
  return item.required === "for_submit";
}

export interface IntakeAction {
  decision: IntakeDecisionKind;
  label: string;
}

const OPEN = new Set<IntakeStatus>(["proposed", "unsatisfied"]);

// What the colleague may do on an item now: only decisions the server accepts for it (lib/intake.ts allowedDecisions).
// The items whose proposal is a single value the server can apply (service.ts recordIntakeDecision); the rest are
// drafts accepted in the chat. A proposed outline is its mapping to the Word template, which the server stores.
const ACCEPTABLE = new Set<string>(["document_type", "name", "template", "output_example", "guardrails", "outline"]);

export function actionsFor(item: Pick<IntakeItem, "id" | "status"> & { proposal?: { value: string; reason?: string } | null }): IntakeAction[] {
  const allowed = allowedDecisions(item.id);
  const out: IntakeAction[] = [];
  if (item.id === "template" && allowed.includes("no_template") && item.status !== "satisfied") {
    out.push({ decision: "no_template", label: "This document type has no template" });
  }
  if (item.status === "proposed" && ACCEPTABLE.has(item.id) && item.proposal?.value) out.push({ decision: "confirmed", label: "Accept" });
  if (OPEN.has(item.status) && allowed.includes("not_applicable")) out.push({ decision: "not_applicable", label: "Does not apply" });
  if (OPEN.has(item.status) && allowed.includes("declined")) out.push({ decision: "declined", label: "Leave out" });
  return out;
}
