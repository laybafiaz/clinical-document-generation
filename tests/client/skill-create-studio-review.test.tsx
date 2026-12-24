// @vitest-environment jsdom
// The Skill Studio's own wiring (components/SkillCreateStudio.tsx), rendered with a mocked backend: Send for MVP Test
// opens the intake checklist with the items that hold review highlighted while any is open, and the reviewer picker
// once none is; and the Download conversation menu shows only to those the route lets download it.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillCreateStudio } from "@/components/SkillCreateStudio";
import { backend, type SkillDetail } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";
import { mayReadConversation } from "@/lib/conversationAccess";
import { SkillDetail as SharedSkillDetail, type IntakeItem, type IntakeState } from "@/shared/api/skills";

const viewer = vi.hoisted(() => ({ current: { name: "Maya Patel", email: "maya.patel@example.com", persona: "skills-creator" } }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: viewer.current, can: () => true, canAccess: () => true }) }));

// Synthetic: an invented brief for study QZ-4471.
const item = (over: Partial<IntakeItem>): IntakeItem => ({
  id: "purpose",
  label: "purpose",
  question: "What is it for?",
  why_it_matters: "The purpose tells the drafter what to achieve.",
  required: "always",
  status: "satisfied",
  value_summary: "",
  source: "record",
  evidence_ref: "",
  asked: { count: 0, last_turn: null },
  proposable: false,
  proposal: null,
  decision: null,
  ...over,
});

const intake = (open: boolean): IntakeState => ({
  items: [
    item({ id: "purpose", label: "purpose", value_summary: "Writes the QZ-4471 visit brief." }),
    item({ id: "template", label: "template", required: "for_submit", status: open ? "unsatisfied" : "satisfied" }),
    item({ id: "guardrails", label: "must-not-do rules", required: "for_submit", status: open ? "unsatisfied" : "satisfied" }),
  ],
  next: open ? "template" : null,
  open_for_submit: open ? ["template", "guardrails"] : [],
});

const skill = (over: Record<string, unknown> = {}): SkillDetail =>
  SharedSkillDetail.parse({
    id: "qz-brief",
    name: "QZ-4471 visit brief",
    owner: "maya.patel@example.com",
    status: "draft",
    description: "Writes the QZ-4471 visit brief.",
    skill_type: "orchestration",
    version: "0.1",
    session_id: "sks-qz",
    intake: intake(true),
    ...over,
  }) as unknown as SkillDetail;

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ models: [] }), { status: 200, headers: { "content-type": "application/json" } }));
  vi.spyOn(backend, "searchUsers").mockResolvedValue([]);
  viewer.current = { name: "Maya Patel", email: "maya.patel@example.com", persona: "skills-creator" };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open(detail: SkillDetail) {
  vi.spyOn(backend, "getSkill").mockResolvedValue(detail);
  const view = render(<SkillCreateStudio skillId={detail.id} />);
  await screen.findByRole("button", { name: "Send for MVP Test" });
  return view;
}

describe("Send for MVP Test", () => {
  it("opens the checklist with the items that hold review highlighted, and no reviewer picker, while any is open", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => undefined);
    const { container } = await open(skill());
    const details = container.querySelector("details[aria-label='Intake checklist']") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByText("What the skill still needs: 2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send for MVP Test" }));
    await waitFor(() => expect(details.open).toBe(true));
    const highlighted = Array.from(container.querySelectorAll("[data-highlighted='true']")).map((row) => row.getAttribute("data-intake-item"));
    expect(highlighted).toEqual(["template", "guardrails"]);
    expect(String(error.mock.calls[0][0])).toContain("template, must-not-do rules");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the reviewer picker once nothing holds review", async () => {
    await open(skill({ intake: intake(false) }));
    fireEvent.click(screen.getByRole("button", { name: "Send for MVP Test" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(document.querySelector("[data-highlighted='true']")).toBeNull();
  });
});

describe("the Download conversation menu", () => {
  it("shows to the owner", async () => {
    await open(skill());
    expect(screen.getByRole("button", { name: "Download conversation" })).toBeTruthy();
  });

  it("shows to a Business Administrator reviewing the skill in Admin Review", async () => {
    viewer.current = { name: "Jordan Lee", email: "jordan.lee@example.com", persona: "business-admin" };
    vi.spyOn(backend, "getSkill").mockResolvedValue(skill({ status: "needs-review" }));
    render(<SkillCreateStudio skillId="qz-brief" />);
    expect(await screen.findByRole("button", { name: "Download conversation" })).toBeTruthy();
  });

  it("does not show to a Business Administrator who is also one of the skill's SME testers", async () => {
    viewer.current = { name: "Jordan Lee", email: "jordan.lee@example.com", persona: "business-admin" };
    vi.spyOn(backend, "getSkill").mockResolvedValue(skill({ status: "needs-review", testers: [{ email: "jordan.lee@example.com", name: "Jordan Lee", status: "complete", verdict: "" }] }));
    render(<SkillCreateStudio skillId="qz-brief" />);
    await screen.findByText("Upload documents");
    expect(screen.queryByRole("button", { name: "Download conversation" })).toBeNull();
  });
});

describe("mayReadConversation, the rule the menu and the route share", () => {
  const record = { owner: "maya.patel@example.com", status: "needs-review", testers: [{ email: "sam.nguyen@example.com" }] };
  it("lets the owner, and a reviewing Business Administrator in Admin Review, read it; never a tester, whatever their persona", () => {
    expect(mayReadConversation(record, { email: "maya.patel@example.com", persona: "skills-creator" })).toBe(true);
    expect(mayReadConversation(record, { email: "jordan.lee@example.com", persona: "business-admin" })).toBe(true);
    expect(mayReadConversation({ ...record, testers: [{ email: "jordan.lee@example.com" }] }, { email: "jordan.lee@example.com", persona: "business-admin" })).toBe(false);
    expect(mayReadConversation({ ...record, status: "draft" }, { email: "jordan.lee@example.com", persona: "business-admin" })).toBe(false);
  });
});
