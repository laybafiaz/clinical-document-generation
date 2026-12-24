"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { backend, type FavoriteItem, type FavoriteKind } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";

export const favoriteHref = (item: Pick<FavoriteItem, "kind" | "id">): string =>
  item.kind === "skill" ? `/skills/${encodeURIComponent(item.id)}` : `/docgen/${encodeURIComponent(item.id)}`;

/** The caller's favourites (DF-7), starting from `initial` when the page already has them, else loaded. */
export function useFavorites(initial?: FavoriteItem[]) {
  const [items, setItems] = useState<FavoriteItem[]>(initial ?? []);
  const [busy, setBusy] = useState(false);
  // The page reloaded its own list (the landing page after a change): start from that.
  const [given, setGiven] = useState(initial);
  if (initial !== given) {
    setGiven(initial);
    setItems(initial ?? []);
  }

  useEffect(() => {
    if (initial) return;
    let alive = true;
    backend
      .favorites()
      .then((row) => alive && setItems(row.favorites))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [initial]);

  const has = useCallback((kind: FavoriteKind, id: string) => items.some((item) => item.kind === kind && item.id === id), [items]);

  const toggle = useCallback(
    async (kind: FavoriteKind, id: string) => {
      const favorite = !items.some((item) => item.kind === kind && item.id === id);
      setBusy(true);
      try {
        setItems((await backend.setFavorite(kind, id, favorite)).favorites);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "The favourite could not be saved. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [items],
  );

  return { items, has, toggle, busy };
}

/** A star that adds the item to, or removes it from, the caller's favourites. */
export function FavoriteStar({ on, name, busy, onToggle }: { on: boolean; name: string; busy?: boolean; onToggle: () => void }) {
  const label = on ? `Remove ${name} from favorites` : `Add ${name} to favorites`;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-full hover:bg-[#f3f4f6] ${on ? "text-[#d97706]" : "text-[#9ca3af]"}`}
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden fill={on ? "currentColor" : "none"}>
        <path
          d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8L12 3.6Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/** The landing page's list of favourites: each a skill or a document, opened from here or unstarred. */
export function FavoritesCard({ items, busy, onRemove }: { items: FavoriteItem[]; busy?: boolean; onRemove: (item: FavoriteItem) => void }) {
  return (
    <section className="surface-card mb-4 px-5 py-4" aria-labelledby="favorites-title">
      <h2 id="favorites-title" className="card-title mb-3">
        Favorites
      </h2>
      {items.length === 0 ? (
        <p className="text-[13px] text-muted">Nothing pinned yet. Star a document or skill to keep it here.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}`} className="flex items-center justify-between gap-3 border-t border-hairline py-2 text-[13px] first:border-t-0">
              <Link href={favoriteHref(item)} className="flex min-w-0 items-center gap-2 text-ink no-underline hover:text-[#6b38fb]">
                <span className="shrink-0 rounded-full bg-[#f3eeff] px-2 py-0.5 text-[10px] font-semibold uppercase text-[#6b38fb]">
                  {item.kind === "skill" ? "Skill" : "Doc"}
                </span>
                <span className="truncate font-medium">{item.title}</span>
              </Link>
              <div className="flex shrink-0 items-center gap-2">
                <span className="rounded-full bg-[#f0f1f3] px-2 py-0.5 font-mono text-[10px] uppercase text-muted">{item.status}</span>
                <FavoriteStar on name={item.title} busy={busy} onToggle={() => onRemove(item)} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
