// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SkillReview } from "@/components/SkillReview";
import { backend, type SkillDetail as ClientSkillDetail } from "@/lib/client/backend";
import { SkillDetail } from "@/shared/api/skills";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { name: "Jordan Lee", email: "jordan.lee@example.com", persona: "business-admin" },
    can: () => true,
    canAccess: () => true,
  }),
}));

const skill = SkillDetail.parse({
  id: "dil",
  name: "Dear Investigator Letter Authoring",
  owner: "aaron.wilkerson@example.com",
  status: "published",
  publication_document: "it1",
  testers: [{ email: "kyle.cottman@example.com", name: "Kyle Cottman", status: "complete", verdict: "Passed" }],
  iterations: [{ id: "it1", output: "# Dear Investigator\n\nThe creator's test document." }],
}) as unknown as ClientSkillDetail;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows a read-only viewer the skill and its SME testing, but none of the creator's test documents", async () => {
  vi.spyOn(backend, "getSkill").mockResolvedValue(skill);
  render(<SkillReview skillId="dil" readOnly />);
  expect(await screen.findByRole("heading", { name: "Dear Investigator Letter Authoring" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "SME testing" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Skill file" })).toBeTruthy();
  expect(screen.queryByText("Attached test document")).toBeNull();
  expect(screen.queryByText(/Attached to the request/i)).toBeNull();
  expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
  expect(document.body.textContent).not.toContain("The creator's test document.");
});

it("still shows the Business Administrator the test document attached to the request", async () => {
  vi.spyOn(backend, "getSkill").mockResolvedValue(skill);
  render(<SkillReview skillId="dil" />);
  expect(await screen.findByRole("heading", { name: "Dear Investigator Letter Authoring" })).toBeTruthy();
  expect(screen.getAllByText("Attached test document").length).toBeGreaterThan(0);
  expect(screen.getAllByText(/^Document 1/)).toHaveLength(1);
  expect(screen.getByText("Attached")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^Open/ })).toHaveLength(1);
  expect(screen.queryByText(/Attached to the request/i)).toBeNull();
});
