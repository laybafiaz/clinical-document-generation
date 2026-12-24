import { cn } from "@/lib/cn";

// The class names the knowledge-layer screens share. A button is always the app's own .btn family (globals.css),
// so a button in the CCMS Playground and one on the home page are the same button; fields, labels, overlines and
// name pills use the style guide's tokens, never a raw colour.

export type Tone = "success" | "warning" | "error" | "info";

export function buttonClass(variant: "primary" | "secondary" | "ghost", size: "md" | "sm" = "md"): string {
  return cn("btn", `btn-${variant}`, size === "sm" && "btn-sm");
}

// A text field's focus: the border in the focus colour and the pale outline, on the field's own classes, since a
// utility beats the base layer's :focus-visible rule.
export const fieldFocus =
  "focus-visible:border-border-focus focus-visible:outline-ai-muted focus-visible:outline-offset-1";

// Text inputs and selects: 36px high, 13px.
export const fieldClass = cn(
  "h-9 min-w-0 rounded-md border border-border-default bg-surface-base px-3 text-13 font-normal text-text-primary",
  fieldFocus,
);

// A label above its field.
export const labelClass = "flex min-w-0 flex-col gap-1 text-12 font-medium text-text-secondary";

// Group labels, table headers, page separators.
export const overlineClass = "text-10 font-bold uppercase leading-none tracking-[0.06em] text-text-secondary";

// A name, not a status: a document type, a JSON hint.
export const neutralPillClass =
  "inline-flex items-center rounded-full border border-border-default bg-surface-base px-2 py-0.5 text-11 font-semibold leading-4 text-text-secondary";
