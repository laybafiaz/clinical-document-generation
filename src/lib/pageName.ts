import { useSyncExternalStore } from "react";

// The name a page gives its own last breadcrumb (an open document's title), for the top bar, which knows only
// the path. One name at a time, tied to the path it names, so a name never shows on another page; only the page
// that gave a name can take it back.

type Named = { path: string; name: string };

let current: Named | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

// Names the page at `path`; the returned function takes the name back.
export function namePage(path: string, name: string): () => void {
  const named = { path, name };
  current = named;
  notify();
  return () => {
    if (current !== named) return;
    current = null;
    notify();
  };
}

export function pageName(path: string): string | null {
  return current?.path === path ? current.name : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePageName(path: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => pageName(path),
    () => null,
  );
}
