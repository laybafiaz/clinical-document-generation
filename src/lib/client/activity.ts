// Counts API requests in flight so the app can show one progress bar for anything slow.

type Listener = (pending: number) => void;

const listeners = new Set<Listener>();
let pending = 0;

function emit(): void {
  for (const listener of listeners) listener(pending);
}

export function trackRequest<T>(work: Promise<T>): Promise<T> {
  pending += 1;
  emit();
  return work.finally(() => {
    pending = Math.max(0, pending - 1);
    emit();
  });
}

export function subscribeActivity(listener: Listener): () => void {
  listeners.add(listener);
  listener(pending);
  return () => {
    listeners.delete(listener);
  };
}
