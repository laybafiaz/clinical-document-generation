import { favoriteItems, setFavorite } from "@/server/favorites";
import { handle, json } from "@/server/http";
import { FavoriteRequest } from "@/shared/api/home";

// The caller's favourite skills and documents, as they may open them now (DF-7).
export const GET = handle({ auth: "required" }, async ({ principal, deps }) => json({ favorites: await favoriteItems(deps, principal.user) }));

export const PUT = handle({ auth: "required", body: FavoriteRequest }, async ({ principal, body, deps }) =>
  json({ favorites: await setFavorite(deps, principal.user, body) }),
);
