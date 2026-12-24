import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// tailwind-merge needs to know the type scale declared in globals.css, otherwise `text-13` is mistaken for a
// colour and dropped next to `text-text-primary`. The shadows (sm to xl) are Tailwind's own names; it knows them.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["10", "11", "12", "13", "14", "16", "18", "20", "24"],
    },
  },
});

// Merge Tailwind classes; later classes win.
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
