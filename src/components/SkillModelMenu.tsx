"use client";

import { useEffect, useRef } from "react";

export type SkillModelOption = {
  id: string;
  label: string;
  group: string;
};

export function SkillModelMenu({
  models,
  value,
  liveIds,
  open,
  disabled,
  onOpenChange,
  onChange,
}: {
  models: SkillModelOption[];
  value: string;
  liveIds: ReadonlySet<string>;
  open: boolean;
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (id: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = models.find((item) => item.id === value);
  const live = liveIds.has(value);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onOpenChange(false);
    }
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onOpenChange]);

  const groups = models.reduce<{ group: string; items: SkillModelOption[] }[]>((acc, item) => {
    const last = acc[acc.length - 1];
    if (last?.group === item.group) last.items.push(item);
    else acc.push({ group: item.group, items: [item] });
    return acc;
  }, []);
  const widest = models.reduce((best, item) => (item.label.length > best.length ? item.label : best), "Choose a model");

  return (
    <div ref={rootRef} className="relative inline-grid">
      <span className="invisible col-start-1 row-start-1 flex h-8 items-center gap-2 px-2.5 text-[13px] font-medium" aria-hidden>
        <span className="h-1.5 w-1.5 shrink-0" />
        <span className="whitespace-nowrap">{widest}</span>
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" />
      </span>
      <button
        type="button"
        disabled={disabled || models.length === 0}
        aria-label={selected ? selected.label : "Choose a model"}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="col-start-1 row-start-1 flex h-8 items-center gap-2 rounded-xl border border-[#e4e4e7] bg-white px-2.5 text-[13px] text-[#18181b] transition hover:border-[#d4d4d8] disabled:opacity-50"
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${live ? "bg-[#1f8a4c]" : "bg-transparent"}`} aria-hidden />
        <span className="whitespace-nowrap text-left font-medium tracking-tight">{selected?.label ?? "Choose a model"}</span>
        <svg
          viewBox="0 0 16 16"
          aria-hidden
          className={`ml-auto h-3.5 w-3.5 shrink-0 text-[#71717a] transition ${open ? "rotate-180" : ""}`}
        >
          <path d="M4 6.5 8 10.5 12 6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Model"
          className="absolute left-0 top-full z-20 mt-1 w-full overflow-y-auto rounded-xl border border-[#e4e4e7] bg-white py-1 shadow-lg"
        >
          {groups.map((group) => (
            <div key={group.group} className="py-0.5">
              <p className="px-2.5 py-1 pl-6 text-[11px] font-medium uppercase tracking-wide text-faint">{group.group}</p>
              {group.items.map((item) => {
                const selectedItem = item.id === value;
                const itemLive = liveIds.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selectedItem}
                    onClick={() => {
                      onChange(item.id);
                      onOpenChange(false);
                    }}
                    className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[13px] hover:bg-[#f6f3ff] ${selectedItem ? "bg-[#f6f3ff] font-medium" : ""}`}
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${itemLive ? "bg-[#1f8a4c]" : "bg-transparent"}`} aria-hidden />
                    <span className="whitespace-nowrap">{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
