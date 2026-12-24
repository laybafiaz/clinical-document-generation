// A user's favourites on their landing page (DF-7): the skills and documents they starred. One small JSON object
// per user in the docgen-web bucket. An item they can no longer open (deleted, unpublished, unshared) is left out
// whenever the list is read, so a favourite never shows what the user may not see.
import { documentReadDenied } from "../lib/server/sessionAuth";
import { normalizeEmail } from "../shared/email";
import type { FavoriteItem } from "../shared/api/home";
import { allowedActions, allowedPages } from "./auth/rbac";
import { safeSegment } from "./data/gcs";
import type { Deps } from "./deps";
import { HttpError } from "./errors";
import { canViewSkill } from "./skills/access";
import type { User } from "./users/store";

export const MAX_FAVORITES = 50;
export type FavoriteKind = "doc" | "skill";
interface FavoriteRef {
  kind: FavoriteKind;
  id: string;
}

const isKind = (value: unknown): value is FavoriteKind => value === "doc" || value === "skill";
const favoritesPath = (email: string) => `favorites/${safeSegment(normalizeEmail(email))}.json`;

async function readRefs(objects: Deps["objects"], email: string): Promise<FavoriteRef[]> {
  const raw = await objects.readText(favoritesPath(email));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { items?: unknown };
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    return items.flatMap((item) => {
      const { kind, id } = (item ?? {}) as { kind?: unknown; id?: unknown };
      return isKind(kind) && typeof id === "string" && id.trim() ? [{ kind, id: id.trim() }] : [];
    });
  } catch {
    return [];
  }
}

async function resolve(deps: Deps, user: User, ref: FavoriteRef): Promise<FavoriteItem | null> {
  if (ref.kind === "skill") {
    const skill = await deps.skills.get(ref.id);
    if (!skill || skill.status === "deleted" || !canViewSkill(skill, { email: user.email, name: user.name, persona: user.persona })) return null;
    return { kind: "skill", id: skill.id, title: skill.name || skill.id, status: skill.status };
  }
  const document = (await deps.documents.currentOf(ref.id))?.document;
  const session = { email: user.email, name: user.name, persona: user.persona, allowedPages: allowedPages(user.persona), allowedActions: allowedActions(user.persona) };
  if (!document || (await documentReadDenied(session, document.id, document.owner))) return null;
  return { kind: "doc", id: document.id, title: document.title || document.id, status: document.status };
}

// The user's favourites, newest first, as they may see them now.
export async function favoriteItems(deps: Deps, user: User): Promise<FavoriteItem[]> {
  const refs = await readRefs(deps.objects, user.email);
  const items = await Promise.all(refs.map((ref) => resolve(deps, user, ref).catch(() => null)));
  return items.filter((item): item is FavoriteItem => item !== null);
}

// Star or unstar a skill or document the user can open; returns their favourites after the change.
export async function setFavorite(deps: Deps, user: User, input: { kind: string; id: string; favorite: boolean }): Promise<FavoriteItem[]> {
  const id = input.id.trim();
  if (!isKind(input.kind) || !id) throw new HttpError(422, "invalid_favorite", "A favourite is a skill or a document, named by its id.");
  const ref: FavoriteRef = { kind: input.kind, id };
  const refs = (await readRefs(deps.objects, user.email)).filter((item) => !(item.kind === ref.kind && item.id === ref.id));
  if (input.favorite) {
    if (!(await resolve(deps, user, ref))) throw new HttpError(404, "favorite_not_found", "That skill or document is not one you can open.");
    if (refs.length >= MAX_FAVORITES) throw new HttpError(409, "too_many_favorites", `You can keep at most ${MAX_FAVORITES} favourites. Remove one first.`);
    refs.unshift(ref);
  }
  await deps.objects.writeText(favoritesPath(user.email), JSON.stringify({ items: refs }), "application/json");
  return favoriteItems(deps, user);
}
