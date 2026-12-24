import { describe, expect, it } from "vitest";
import { showsReviewDrawer, tabAfterSelect } from "@/components/workspaceTab";

// The review drawer and "How it's built": the drawer is the canvas's, so it is never drawn over the plan.

describe("the workspace tabs and the review drawer", () => {
  it("draws the drawer over the document, never over How it's built", () => {
    expect(showsReviewDrawer("sections")).toBe(true);
    expect(showsReviewDrawer("chat")).toBe(true);
    expect(showsReviewDrawer("skill")).toBe(true);
    expect(showsReviewDrawer("built")).toBe(false);
  });

  it("returns to the document when a section is picked from How it's built, and keeps the tab otherwise", () => {
    expect(tabAfterSelect("built")).toBe("sections");
    expect(tabAfterSelect("sections")).toBe("sections");
    expect(tabAfterSelect("chat")).toBe("chat");
    expect(tabAfterSelect("skill")).toBe("skill");
  });
});
