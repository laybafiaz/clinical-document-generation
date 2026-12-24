// The assistant's reply can mention a part of the platform by name; each
// name maps to a navigation chip under the bubble. A chip whose area is
// closed to the signed-in person (`canAccess`) is left out rather than
// shown as a dead link.

import type { NavArea } from "@/lib/rbac";

export type NavChip = {
  label: string;
  href: string;
  pattern: RegExp;
  area?: NavArea;
};

export const NAV_CHIPS: NavChip[] = [
  {
    label: "Skill Studio",
    href: "/skills",
    pattern: /Skill\s+(?:Studio|Creator)\b|Skills?\s+Library/i,
    area: "skills",
  },
  { label: "DocGen", href: "/docgen", pattern: /\bDocGen\b/i, area: "docgen" },
  { label: "Sources", href: "/knowledge/sources", pattern: /\b(?:Library|Knowledge|Sources)\b/i, area: "knowledge" },
  { label: "Notifications", href: "/notifications", pattern: /\bNotifications?\b/i },
  { label: "Home", href: "/", pattern: /\bHome\b/i, area: "home" },
];

/** The chips a reply's text mentions, each kept only when its area is open. */
export function visibleChips(text: string, canAccess: (area: NavArea) => boolean): { label: string; href: string }[] {
  const seen = new Set<string>();
  const chips: { label: string; href: string }[] = [];
  for (const { label, href, pattern, area } of NAV_CHIPS) {
    if (seen.has(label) || !pattern.test(text)) continue;
    if (area && !canAccess(area)) continue;
    seen.add(label);
    chips.push({ label, href });
  }
  return chips;
}
