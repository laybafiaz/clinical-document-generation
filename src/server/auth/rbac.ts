// RBAC for the four DocForge personas. Older ids still arrive from stored rows
// and the UI; they resolve to the canonical ids.
export const PERSONAS = ["document-creator", "skills-creator", "business-admin", "administrator"] as const;
export type Persona = (typeof PERSONAS)[number];

const ALIASES: Record<string, Persona> = {
  "skill-creator": "skills-creator",
  "document-author": "document-creator",
  "system-admin": "administrator",
  "system-administrator": "administrator",
  "business-administrator": "business-admin",
};

// Destinations from each persona's landing page. Order matters: the UI shows
// them in this order and the API returns them in this order.
export const PAGES = {
  home: ["document-creator", "skills-creator", "business-admin", "administrator"],
  documents: ["document-creator", "business-admin"],
  "document-new": ["document-creator"],
  document: ["document-creator", "business-admin"],
  skills: ["document-creator", "skills-creator", "business-admin"],
  skill: ["document-creator", "skills-creator", "business-admin"],
  knowledge: ["document-creator", "skills-creator", "business-admin", "administrator"],
  "knowledge-review": ["document-creator", "skills-creator", "business-admin", "administrator"],
  "knowledge-standards": ["document-creator", "skills-creator", "business-admin"],
  "knowledge-benchmarks": ["administrator"],
  playground: ["document-creator", "skills-creator", "business-admin"],
} as const satisfies Record<string, readonly Persona[]>;
export type Page = keyof typeof PAGES;

export const ACTIONS = {
  "benchmark.read": ["administrator"],
  "docgen.create": ["document-creator"],
  "docgen.generate": ["document-creator"],
  "docgen.approve": ["document-creator"],
  "docgen.export": ["document-creator"],
  "docgen.regenerate": ["document-creator"],
  "skill.create": ["skills-creator"],
  "skill.edit": ["skills-creator"],
  "skill.eval": ["skills-creator"],
  "skill.publish": ["business-admin"],
  "user.manage": ["administrator"],
} as const satisfies Record<string, readonly Persona[]>;
export type Action = keyof typeof ACTIONS;

export function canonicalPersona(value: string | null | undefined): Persona | null {
  const key = (value ?? "").trim();
  if (!key) return null;
  if (Object.hasOwn(ALIASES, key)) return ALIASES[key];
  return (PERSONAS as readonly string[]).includes(key) ? (key as Persona) : null;
}

const includes = (list: readonly Persona[], persona: string): boolean => (list as readonly string[]).includes(persona);

export function canPage(persona: string, page: string): boolean {
  return Object.hasOwn(PAGES, page) && includes(PAGES[page as Page], persona);
}
// What anyone without skill.create is told when they try to start a skill, wherever they try it.
export const NO_SKILL_PERMISSION = "You do not have permission to create a skill.";

export function canDo(persona: string, action: string): boolean {
  return Object.hasOwn(ACTIONS, action) && includes(ACTIONS[action as Action], persona);
}
export function allowedPages(persona: string): Page[] {
  return (Object.keys(PAGES) as Page[]).filter((page) => includes(PAGES[page], persona));
}

const isKnowledgePage = (page: string): boolean => page === "knowledge" || page.startsWith("knowledge-");

// The knowledge pages are the CCMS source catalog. Without a search service there is nothing to show, so they stay off the session.
export function pagesForSession(persona: string, knowledgeEnabled: boolean): Page[] {
  const pages = allowedPages(persona);
  return knowledgeEnabled ? pages : pages.filter((page) => !isKnowledgePage(page));
}
export function allowedActions(persona: string): Action[] {
  return (Object.keys(ACTIONS) as Action[]).filter((action) => includes(ACTIONS[action], persona));
}
