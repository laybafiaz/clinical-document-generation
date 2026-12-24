import { HttpError } from "../errors";
import { canonicalPersona, type Persona } from "../auth/rbac";
import { normalizeEmail } from "../../shared/email";
import type { User, UserStatus } from "./store";

export const PENDING: UserStatus = "pending";
export const NO_ROLE_LABEL = "No role yet";

const ROLE_LABELS: Record<Persona, string> = {
  "document-creator": "Document Author",
  "skills-creator": "Skills Creator",
  "business-admin": "Business Administrator",
  administrator: "System Administrator",
};

export function roleLabel(persona: Persona): string {
  return ROLE_LABELS[persona];
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts.slice(0, 2).map((part) => part[0]).join("").toUpperCase() : "?";
}

export function nameFromEmail(email: string): string {
  const local = email.split("@", 1)[0];
  const parts = local.split(/[._-]+/).filter(Boolean);
  return parts.map((part) => part[0].toUpperCase() + part.slice(1)).join(" ") || local;
}

export function newUser(input: { email: string; name: string; persona: string }): User {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  if (!email.includes("@") || !name) throw new HttpError(422, "invalid_user", "Email and name are required.");
  const persona = canonicalPersona(input.persona);
  if (!persona) throw new HttpError(422, "unknown_persona", "Unknown persona.");
  return { email, name, persona, role: roleLabel(persona), initials: initialsFor(name), status: "active", sub: "" };
}

// A first corporate sign-in with no account: a role-less row the administrator
// sees. It opens no session until a role is set.
export function pendingUser(email: string, name = ""): User {
  const key = normalizeEmail(email);
  const display = name.trim() || nameFromEmail(key);
  return { email: key, name: display, persona: "", role: NO_ROLE_LABEL, initials: initialsFor(display), status: PENDING, sub: "" };
}

export function withRole(user: User, persona: string): { user: User; first: boolean; changed: boolean } {
  const canonical = canonicalPersona(persona);
  if (!canonical) throw new HttpError(422, "unknown_persona", "Unknown role.");
  const first = user.status === PENDING || !user.persona;
  const changed = user.persona !== canonical;
  if (!first && !changed) return { user, first, changed };
  return {
    user: { ...user, persona: canonical, role: roleLabel(canonical), status: user.status === PENDING ? "active" : user.status },
    first,
    changed,
  };
}

export function withStatus(user: User, status: "active" | "inactive"): User {
  return { ...user, status };
}

// The shape the browser's user administration reads.
export function toSummary(user: User) {
  return { email: user.email, name: user.name, role: user.role, skill_count: 0, doc_count: 0, is_online: false, status: user.status, persona: user.persona };
}
