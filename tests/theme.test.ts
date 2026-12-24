import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "@/lib/cn";

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) return sources(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

// The DocForge tokens the document workspace and the library use, with the values the designer's guide gives them.
const DocForge: Record<string, string> = {
  "--color-brand": "#2f3bc8",
  "--color-brand-hover": "#2533a8",
  "--color-brand-light": "#eef0fb",
  "--color-ai": "#6366f1",
  "--color-ai-hover": "#4f46e5",
  "--color-ai-light": "#eef2ff",
  "--color-ai-muted": "#c7d2fe",
  "--color-text-primary": "#111827",
  "--color-text-secondary": "#6b7280",
  "--color-text-tertiary": "#9ca3af",
  "--color-text-disabled": "#d1d5db",
  "--color-text-inverse": "#ffffff",
  "--color-surface-base": "#ffffff",
  "--color-surface-raised": "#ffffff",
  "--color-surface-inset": "#f9fafb",
  "--color-surface-muted": "#f3f4f6",
  "--color-border-default": "#e5e7eb",
  "--color-border-strong": "#d1d5db",
  "--color-border-focus": "#6366f1",
  "--color-border-error": "#ef4444",
  "--color-status-success": "#22c55e",
  "--color-status-success-bg": "#dcfce7",
  "--color-status-success-text": "#15803d",
  "--color-status-warning": "#f59e0b",
  "--color-status-warning-bg": "#fef3c7",
  "--color-status-warning-text": "#92400e",
  "--color-status-error": "#ef4444",
  "--color-status-error-bg": "#fee2e2",
  "--color-status-error-text": "#991b1b",
  "--color-status-info": "#3b82f6",
  "--color-status-info-bg": "#dbeafe",
  "--color-status-info-text": "#1e40af",
  "--color-primary-hover": "#1f2937",
  "--color-primary-active": "#374151",
  "--shadow-sm": "0 1px 2px rgba(0, 0, 0, 0.05)",
  "--shadow-md": "0 4px 6px -1px rgba(0, 0, 0, 0.08), 0 2px 4px -1px rgba(0, 0, 0, 0.04)",
  "--shadow-lg": "0 10px 15px -3px rgba(0, 0, 0, 0.08), 0 4px 6px -2px rgba(0, 0, 0, 0.04)",
  "--shadow-xl": "0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)",
  "--breakpoint-tablet": "800px",
  "--breakpoint-desk": "1100px",
};
const TEXT_SCALE = ["10", "11", "12", "13", "14", "16", "18", "20", "24"];

describe("the DocForge tokens in globals.css", () => {
  const theme = read("src/app/globals.css");
  const declared = (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(theme)?.[1].trim().toLowerCase();

  it("declares every token with the value the guide gives it", () => {
    for (const [name, value] of Object.entries(DocForge)) expect(declared(name), name).toBe(value);
    for (const size of TEXT_SCALE) expect(declared(`--text-${size}`), size).toBe(`${size}px`);
  });

  it("ships Inter and JetBrains Mono with the app and never asks Google Fonts, at build or run time", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).not.toMatch(/next\/font\/google/);
    expect(layout).toMatch(/const inter = localFont\(\{[\s\S]*?variable: "--font-sans"/);
    expect(layout).toMatch(/const mono = localFont\(\{[\s\S]*?JetBrainsMono[\s\S]*?variable: "--font-mono"/);
    expect(theme).toMatch(/--font-mono:\s*var\(--font-mono\)/);
    for (const path of sources("src"))
      expect(read(path), path).not.toMatch(/@fontsource|fonts\.(googleapis|gstatic)\.com/);
  });
});

describe("cn()", () => {
  it("keeps a font size next to a colour and lets the later size win", () => {
    expect(cn("text-13 text-text-primary")).toBe("text-13 text-text-primary");
    expect(cn("text-10 font-bold text-status-warning-text")).toBe("text-10 font-bold text-status-warning-text");
    expect(cn("px-4 py-2 text-13", "px-3 py-1.5 text-12")).toBe("px-3 py-1.5 text-12");
  });

  it("merges exactly the sizes the theme declares", () => {
    const merged = /text: \[([^\]]*)\]/.exec(read("src/lib/cn.ts"))![1].match(/\d+/g)!.sort();
    expect(merged).toEqual([...TEXT_SCALE].sort());
  });
});
