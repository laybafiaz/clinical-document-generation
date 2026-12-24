// A viewer's role on one skill, and which page that role gets. Pure, so the
// server (access control) and the browser (page choice) read the same rule.
export type SkillRole = "owner" | "tester" | "reviewer" | "other";
export type SkillPageView = "studio" | "review" | "readonly";

interface SkillParties {
  owner?: string | null;
  testers?: ReadonlyArray<{ email: string }> | null;
}

interface Viewing {
  email: string;
  persona: string;
}

const norm = (value: string | null | undefined): string => (value ?? "").trim().toLowerCase();

export function skillRoleOf(skill: SkillParties, viewer: Viewing): SkillRole {
  const email = norm(viewer.email);
  if (email && norm(skill.owner) === email) return "owner";
  if (email && (skill.testers ?? []).some((item) => norm(item.email) === email)) return "tester";
  if (viewer.persona === "business-admin") return "reviewer";
  return "other";
}

// Owners and testers work in the studio (it lays itself out for a tester);
// a reviewer gets the review page; anyone else only reads.
export function skillPageView(role: SkillRole): SkillPageView {
  if (role === "owner" || role === "tester") return "studio";
  if (role === "reviewer") return "review";
  return "readonly";
}

export function findTester<T extends { email: string }>(testers: ReadonlyArray<T> | null | undefined, email: string | null | undefined): T | undefined {
  const needle = norm(email);
  return needle ? (testers ?? []).find((item) => norm(item.email) === needle) : undefined;
}
