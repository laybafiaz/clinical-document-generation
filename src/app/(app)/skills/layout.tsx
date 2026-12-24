import type { Metadata } from "next";

// Every Skill Studio page is a client page; the tab title comes from here.
export const metadata: Metadata = {
  title: "Skill Studio",
};

export default function SkillsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
