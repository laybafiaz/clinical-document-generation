// Which Builder replies a proposal card may still answer, shared by the chat route (server/skill-sessions/chat.ts),
// the intake's held prompts (lib/intake.ts heldPrompts) and the cards under each reply
// (components/SkillCreateStudio.tsx). Pure, like lib/intake.ts.

// The kind of the colleague's line for a card answer sent with no message ("Accepted: ...", "Declined: ...").
export const CARD_ANSWER = "answer";

// The latest Builder reply, and each reply before it that a card answer (and nothing else but test runs) followed: a
// card answers only what it names and leaves the rest of its reply open. A message the colleague typed, or a reply
// that came straight after another, ends the chain.
export function answerableReplies<T extends { role?: string; kind?: string }>(messages: readonly T[]): T[] {
  const replies: T[] = [];
  let bridged = true;
  for (const message of [...messages].reverse()) {
    if (message.role === "assistant") {
      if (message.kind === "run") continue;
      if (!bridged) break;
      replies.push(message);
      bridged = false;
    } else if (message.kind === CARD_ANSWER) {
      bridged = true;
    } else {
      break;
    }
  }
  return replies;
}
