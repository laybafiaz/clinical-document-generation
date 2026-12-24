import { useEffect, useEffectEvent, type RefObject } from "react";

// How an open menu or popover is dismissed: Escape from anywhere, a press outside it, and when asked, a focus that
// moves to an element outside it. The decision is a plain function of the event; the hook listens on the document
// only while the popup is open, and stops when it closes or unmounts.

export type Dismissal = "escape" | "outside";

type Seen = { type: string; key?: string; target: EventTarget | null };

// What an event does to an open popup whose elements, its toggle included, sit inside `area`: Escape dismisses it,
// a press or a focus anywhere else dismisses it, anything else leaves it open.
export function dismissal(event: Seen, area: Pick<Node, "contains"> | null): Dismissal | null {
  if (event.type === "keydown") return event.key === "Escape" ? "escape" : null;
  return area?.contains(event.target as Node | null) ? null : "outside";
}

// Calls `onDismiss` with the reason while `open` is true; with `focus`, a focus that moves to an element outside the
// area dismisses too. A focus that goes nowhere (the window loses it, a click lands on plain text) does not.
export function useDismiss(
  open: boolean,
  area: RefObject<HTMLElement | null>,
  onDismiss: (reason: Dismissal) => void,
  { focus = false }: { focus?: boolean } = {},
): void {
  const dismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    if (!open) return;
    const types = focus ? ["keydown", "pointerdown", "focusin"] : ["keydown", "pointerdown"];
    const listen = (event: Event) => {
      const reason = dismissal(event, area.current);
      if (reason) dismiss(reason);
    };
    for (const type of types) document.addEventListener(type, listen);
    return () => {
      for (const type of types) document.removeEventListener(type, listen);
    };
  }, [open, area, focus]);
}
