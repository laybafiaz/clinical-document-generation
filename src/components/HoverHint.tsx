import type { ReactNode } from "react";

/**
 * Explains a disabled control on hover and focus. Disabled buttons get no pointer
 * events, so the wrapper carries the hover and the reason is readable by screen readers.
 */
export function HoverHint({
  hint,
  align = "right",
  children,
}: {
  hint: string | null;
  align?: "left" | "right";
  children: ReactNode;
}) {
  if (!hint) return <>{children}</>;
  return (
    <span className="group/hint relative inline-flex" tabIndex={0} aria-label={hint}>
      <span className="inline-flex [&>button:disabled]:pointer-events-none">{children}</span>
      <span
        role="tooltip"
        className={`pointer-events-none absolute bottom-full z-30 mb-2 w-max max-w-[280px] rounded-md bg-[#18181b] px-2.5 py-1.5 text-[11.5px] font-medium leading-4 text-white opacity-0 shadow-sm transition group-hover/hint:opacity-100 group-focus/hint:opacity-100 ${align === "left" ? "left-0" : "right-0"}`}
      >
        {hint}
      </span>
    </span>
  );
}
