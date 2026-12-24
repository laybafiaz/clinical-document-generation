// An in-process try-lock per skill or document. A change that needs the
// record to itself (a chat turn, a test document, Start new version, a
// PATCH, a publish decision, a download audit) takes its lock. A second
// skill change is refused at once with 409 instead of waiting, so a slow
// model call does not stack requests. A second download waits, so both
// audit lines are written.
//
// Across Cloud Run instances the skill store also refuses a write whose
// expected integer version is no longer current, and the document store
// refuses a download whose written_at is no longer current.
import { HttpError } from "./errors";

const held = new Set<string>();

const SKILL_BUSY = "Another change to this skill is still running. Try again when it finishes.";

const documentTails = new Map<string, Promise<void>>();

async function withKeyedLock<T>(key: string, code: string, message: string, fn: () => Promise<T>): Promise<T> {
  if (held.has(key)) throw new HttpError(409, code, message);
  held.add(key);
  try {
    return await fn();
  } finally {
    held.delete(key);
  }
}

// Runs fn holding the skill's lock and releases it however fn ends (resolve,
// reject, or a synchronous throw). The check and the take happen in the same
// synchronous step, so two callers can never both get in.
export async function withSkillLock<T>(skillId: string, fn: () => Promise<T>): Promise<T> {
  return withKeyedLock(`skill:${skillId}`, "skill_busy", SKILL_BUSY, fn);
}

// Download audit is a short write: wait for the in-flight one instead of
// refusing, so a second click still lands on the trail.
export async function withDocumentLock<T>(documentId: string, fn: () => Promise<T>): Promise<T> {
  const key = `document:${documentId}`;
  const previous = documentTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const finished = new Promise<void>((resolve) => {
    release = resolve;
  });
  const next = previous.then(
    () => finished,
    () => finished,
  );
  documentTails.set(key, next);
  await previous.catch(() => undefined);
  held.add(key);
  try {
    return await fn();
  } finally {
    held.delete(key);
    release();
    if (documentTails.get(key) === next) documentTails.delete(key);
  }
}

// The keys currently held; for tests.
export function heldLocks(): string[] {
  return [...held];
}
