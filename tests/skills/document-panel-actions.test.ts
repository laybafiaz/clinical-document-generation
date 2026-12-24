import { describe, expect, it } from "vitest";
import { documentPanelActions } from "@/components/skillDocumentActions";

describe("documentPanelActions", () => {
  it("gives the creator Generate in the Feedback tab at mvp-complete, whatever the status", () => {
    expect(documentPanelActions({ isOwner: true, iterationCount: 1 }).canGenerate).toBe(true);
  });

  it("gives a tester no Generate", () => {
    expect(documentPanelActions({ isOwner: false, iterationCount: 3 }).canGenerate).toBe(false);
  });

  it("shows Compare only with two or more documents", () => {
    expect(documentPanelActions({ isOwner: true, iterationCount: 1 }).canCompare).toBe(false);
    expect(documentPanelActions({ isOwner: true, iterationCount: 2 }).canCompare).toBe(true);
  });
});
