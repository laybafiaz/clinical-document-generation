// Short confirmations after an action finishes ("Comment added"). Shown by <Toaster />.

export type ToastTone = "success" | "info" | "error";

export type ToastItem = { id: number; message: string; tone: ToastTone };

type Listener = (item: ToastItem) => void;

const listeners = new Set<Listener>();
let nextId = 1;

function show(message: string, tone: ToastTone): void {
  const item = { id: nextId++, message, tone };
  for (const listener of listeners) listener(item);
}

export const toast = {
  success: (message: string) => show(message, "success"),
  info: (message: string) => show(message, "info"),
  error: (message: string) => show(message, "error"),
};

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
