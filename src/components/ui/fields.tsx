import type { InputHTMLAttributes, SelectHTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { fieldClass, fieldFocus } from "./classes";
import { Icon } from "./Icon";

// The two fields the filters use: a native select with the style guide's chevron, and the pill-shaped search.
// Both stay native elements, so the keyboard and the screen reader get what the browser gives them.

export function SelectField({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cn("relative inline-flex min-w-0", className)}>
      <select {...props} className={cn(fieldClass, "w-full appearance-none pr-8")}>
        {children}
      </select>
      <svg
        aria-hidden="true"
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="none"
        className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-text-tertiary"
      >
        <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </span>
  );
}

// `sm` is 32px high, for toolbars.
export function SearchField({
  label,
  value,
  onChange,
  placeholder,
  size = "md",
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  size?: "md" | "sm";
  className?: string;
}) {
  return (
    <span className={cn("relative inline-flex min-w-0 items-center", className)}>
      <span aria-hidden="true" className="pointer-events-none absolute left-3 flex text-text-tertiary">
        <Icon name="search" size={14} />
      </span>
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className={cn(
          "w-full rounded-full border border-border-default bg-surface-base pr-3 pl-8 text-13 text-text-primary",
          fieldFocus,
          size === "md" ? "h-9" : "h-8",
        )}
      />
    </span>
  );
}

export function CheckboxField({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  return (
    <input
      {...props}
      type="checkbox"
      className={cn("size-4 shrink-0 rounded border-border-default accent-accent", fieldFocus, className)}
    />
  );
}
