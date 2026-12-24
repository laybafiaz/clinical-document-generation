import { z } from "zod";
import { SkillSummary } from "./skills";
import { UserSummary } from "./users";

export const StatItem = z.object({ key: z.string(), label: z.string(), value: z.number().int() });
export const DocumentSummary = z.object({ id: z.string(), title: z.string(), meta: z.string(), status: z.string(), skill_id: z.string(), skill_version: z.string() });
export const ActivityItem = z.object({ at: z.string(), who: z.string(), text: z.string(), at_iso: z.string() });
export const TestSuiteSummary = z.object({ skills_with_run: z.number().int(), allowed: z.number().int(), disallowed: z.number().int() });
export const SkillUsage = z.object({ skill_id: z.string(), name: z.string(), doc_count: z.number().int(), approved_count: z.number().int() });
export const FavoriteItem = z.object({ kind: z.string(), id: z.string(), title: z.string(), status: z.string() });
// Star (favorite: true) or unstar a skill or document (DF-7).
export const FavoriteRequest = z.object({ kind: z.enum(["doc", "skill"]), id: z.string().min(1), favorite: z.boolean() });
export const FavoritesResponse = z.object({ favorites: z.array(FavoriteItem) });

// Landing-page payload; optional fields are populated only for the persona that shows them.
export const HomeResponse = z.object({
  persona: z.string(),
  role: z.string(),
  name: z.string(),
  initials: z.string(),
  greeting: z.string(),
  kicker: z.string(),
  lede: z.string(),
  allowed_pages: z.array(z.string()),
  allowed_actions: z.array(z.string()),
  stats: z.array(StatItem),
  documents: z.array(DocumentSummary).nullable(),
  skills: z.array(SkillSummary).nullable(),
  users: z.array(UserSummary).nullable(),
  recent_activity: z.array(ActivityItem).nullable(),
  top_skills_usage: z.array(SkillUsage).nullable(),
  test_suite: TestSuiteSummary.nullable(),
  ops_metrics: z.record(z.string(), z.string()).nullable(),
  favorites: z.array(FavoriteItem),
});
export type StatItem = z.output<typeof StatItem>;
export type DocumentSummary = z.output<typeof DocumentSummary>;
export type ActivityItem = z.output<typeof ActivityItem>;
export type SkillUsage = z.output<typeof SkillUsage>;
export type FavoriteItem = z.output<typeof FavoriteItem>;
export type HomeResponse = z.output<typeof HomeResponse>;
