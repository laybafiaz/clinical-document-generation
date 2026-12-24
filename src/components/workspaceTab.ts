// The workspace's left-pane tabs, and what each means for the review drawer. Pure, so tests read the same rules.

export type WorkspaceTab = "sections" | "chat" | "skill" | "built";

// The review drawer belongs to the document canvas. "How it's built" replaces the canvas, so the drawer is not
// drawn over it; the selected section is kept and its drawer comes back with the document.
export const showsReviewDrawer = (tab: WorkspaceTab): boolean => tab !== "built";

// A section picked in the tree while "How it's built" is open returns to the document, where the section and its
// drawer are; on the other tabs the tab stays.
export const tabAfterSelect = (tab: WorkspaceTab): WorkspaceTab => (tab === "built" ? "sections" : tab);
