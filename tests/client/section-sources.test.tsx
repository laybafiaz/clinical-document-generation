// @vitest-environment jsdom
// The per-section sources editor (components/SectionSourcesEditor.tsx) and the pure rules behind it
// (components/sectionSources.ts): the Sources line rewritten in a section's content, source_mapping kept in its metadata,
// the checks before a save, the owner-only card, and a server refusal shown inline.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SectionSourcesEditor } from "@/components/SectionSourcesEditor";
import { checkSources, declaredSources, findSection, mappedSources, sectionsWithSources, withDeclaredSources, withMappedSources } from "@/components/sectionSources";
import { BackendError, backend, type SkillDetail, type SkillSectionSources } from "@/lib/client/backend";

const auth = vi.hoisted(() => ({ email: "maya.patel@example.invalid" }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { email: auth.email } }) }));

beforeEach(() => {
  auth.email = "maya.patel@example.invalid";
  // A save re-reads the skill as it stands; by default that is the skill the card was given.
  vi.spyOn(backend, "getSkill").mockResolvedValue(skill);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Synthetic: an invented skill for study QZ-4471.
const SECTIONS = [
  { name: "Study summary", content: "**Expectation:** Summarise the study.\n**Sources:** Clinical study report, Protocol", metadata: { human_review_trigger: "Any death", source_mapping: [{ source: "Synopsis" }] } },
  { name: "Study title", content: "**Expectation:** The title.", metadata: { kind: "input", input_key: "title" } },
];
const skill = { id: "s1", owner: "maya.patel@example.invalid", version: "v1", sections: SECTIONS } as unknown as SkillDetail;

const view = (over: Partial<SkillSectionSources> = {}): SkillSectionSources => ({
  section_id: "study-summary", heading: "Study summary", kind: "evidence", reads_sources: true,
  declared: ["Clinical study report", "Protocol"], source_mapping: ["Synopsis"],
  uploads: [
    { name: "QZ-4471 Clinical Study Report.md", kind: "reference", declared: ["Clinical study report"], mapping: [] },
    { name: "Notes.md", kind: "reference", declared: [], mapping: [] },
  ],
  unmatched_declared: ["Protocol"], unmatched_mapping: ["Synopsis"], fallback: null, note: "", ...over,
});

describe("withDeclaredSources", () => {
  it("replaces the Sources line, keeping every other line", () => {
    expect(withDeclaredSources(SECTIONS[0].content, ["Safety report"])).toBe("**Expectation:** Summarise the study.\n**Sources:** Safety report");
  });

  it("adds a Sources line to a section with none, and removes it when the list is empty", () => {
    expect(withDeclaredSources("**Expectation:** Do it.", ["A", "B"])).toBe("**Expectation:** Do it.\n**Sources:** A, B");
    expect(withDeclaredSources("", ["A"])).toBe("**Sources:** A");
    expect(withDeclaredSources("**Expectation:** Do it.\n**Sources:** A\n**If missing:** Ask.", [])).toBe("**Expectation:** Do it.\n**If missing:** Ask.");
    expect(withDeclaredSources("**Expectation:** Do it.", [])).toBe("**Expectation:** Do it.");
  });

  it("replaces a wrapped Sources field whole, up to the next label", () => {
    const content = "**Sources:** A,\nB and more\n**If missing:** Ask.";
    expect(withDeclaredSources(content, ["C"])).toBe("**Sources:** C\n**If missing:** Ask.");
  });

  it("round-trips through the readers the skill uses", () => {
    expect(declaredSources(withDeclaredSources("**Expectation:** x", ["Clinical study report", "Protocol"]))).toEqual(["Clinical study report", "Protocol"]);
  });
});

describe("source_mapping and the PATCH body", () => {
  it("sets source_mapping and keeps the other metadata, dropping the key (and empty metadata) when cleared", () => {
    expect(withMappedSources({ kind: "evidence", human_review_trigger: "x" }, ["A", "B"])).toEqual({ kind: "evidence", human_review_trigger: "x", source_mapping: [{ source: "A" }, { source: "B" }] });
    expect(withMappedSources({ source_mapping: [{ source: "A" }] }, [])).toBeNull();
    expect(withMappedSources({ human_review_trigger: "x", source_mapping: [{ source: "A" }] }, [])).toEqual({ human_review_trigger: "x" });
    expect(mappedSources({ source_mapping: [{ source: " A " }, { source: "" }, null] })).toEqual(["A"]);
  });

  it("keeps the other fields of a mapping entry that stays, and of one renamed in place", () => {
    const metadata = { source_mapping: [{ source: "Synopsis", weight: 2, note: "first" }, { source: "Appendix", weight: 1 }] };
    expect(withMappedSources(metadata, ["Appendix", "Synopsis"])).toEqual({ source_mapping: [{ source: "Appendix", weight: 1 }, { source: "Synopsis", weight: 2, note: "first" }] });
    expect(withMappedSources(metadata, ["Synopsis", "Appendix B"])).toEqual({ source_mapping: [{ source: "Synopsis", weight: 2, note: "first" }, { source: "Appendix B", weight: 1 }] });
    expect(withMappedSources(metadata, ["Synopsis", "Appendix", "New one"])).toEqual({ source_mapping: [{ source: "Synopsis", weight: 2, note: "first" }, { source: "Appendix", weight: 1 }, { source: "New one" }] });
  });

  it("changes only the chosen section, and none of its other metadata", () => {
    const next = sectionsWithSources(SECTIONS, 0, ["Safety report"], ["Adverse events"]);
    expect(next[1]).toBe(SECTIONS[1]);
    expect(next[0]).toEqual({
      name: "Study summary",
      content: "**Expectation:** Summarise the study.\n**Sources:** Safety report",
      metadata: { human_review_trigger: "Any death", source_mapping: [{ source: "Adverse events" }] },
    });
  });
});

describe("checkSources", () => {
  it("accepts a plain list", () => {
    expect(checkSources(["Clinical study report"], ["Synopsis"], null)).toEqual({ declared: [], mapping: [] });
  });

  it("names a comma, a duplicate, an over-long value and too many sources, in plain words", () => {
    const found = checkSources(["A, B", "a", "A", "x".repeat(300)], ["M", "m", "y".repeat(600), ...Array.from({ length: 20 }, (_, i) => `S${i}`)], null);
    expect(found.declared).toContain('"A, B" has a comma. Sources are separated by commas, so enter each source on its own line.');
    expect(found.declared).toContain('"A" is listed twice.');
    expect(found.declared).toContain("A source can be at most 256 characters.");
    expect(found.mapping).toContain('"m" is listed twice.');
    expect(found.mapping).toContain("A mapped source can be at most 500 characters.");
    expect(found.mapping).toContain("A section can map at most 20 sources.");
  });

  it("carries the skill's own refusal of a source_mapping on a section of another kind", () => {
    const found = checkSources([], ["Synopsis"], { kind: "input", input_key: "title" });
    expect(found.mapping.join(" ")).toContain("source_mapping is for a section of kind");
  });
});

describe("the editor card", () => {
  it("is drawn for the owner only", () => {
    auth.email = "sarah.chen@example.invalid";
    const { container } = render(<SectionSourcesEditor skill={skill} busy={false} onSaved={() => undefined} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the declared names, the mapping and which uploads each matches, today", async () => {
    const read = vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view());
    render(<SectionSourcesEditor skill={skill} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
    await waitFor(() => expect(screen.getByText("QZ-4471 Clinical Study Report.md")).toBeTruthy());
    expect(read).toHaveBeenCalledWith("s1", "study-summary", undefined);
    expect(screen.getByText("matches Clinical study report")).toBeTruthy();
    expect(screen.getByText("matches none of this section's names")).toBeTruthy();
    expect(screen.getByText(/No input document matches Protocol\./)).toBeTruthy();
    expect((screen.getByLabelText("Sources") as HTMLTextAreaElement).value).toBe("Clinical study report\nProtocol");
    expect((screen.getByLabelText("Source mapping") as HTMLTextAreaElement).value).toBe("Synopsis");
  });

  it("saves through the skill's PATCH with only that section changed, then reads the section again", async () => {
    const read = vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view());
    const patch = vi.spyOn(backend, "updateSkill").mockResolvedValue({ ...skill, version: "v2" } as SkillDetail);
    const saved = vi.fn();
    render(<SectionSourcesEditor skill={skill} busy={false} onSaved={saved} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
    await waitFor(() => screen.getByLabelText("Sources"));
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Safety report\n\n  Protocol " } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    const [id, body] = patch.mock.calls[0];
    expect(id).toBe("s1");
    expect(body.sections?.[0]).toMatchObject({ content: "**Expectation:** Summarise the study.\n**Sources:** Safety report, Protocol", metadata: { human_review_trigger: "Any death", source_mapping: [{ source: "Synopsis" }] } });
    expect(body.sections?.[1]).toBe(SECTIONS[1]);
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1));
  });

  it("shows a problem inline and sends nothing", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view());
    const patch = vi.spyOn(backend, "updateSkill");
    render(<SectionSourcesEditor skill={skill} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
    await waitFor(() => screen.getByLabelText("Sources"));
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Clinical study report, Protocol" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    expect((await screen.findByRole("alert")).textContent).toContain("has a comma");
    expect(patch).not.toHaveBeenCalled();
  });

  it("shows the server's refusal inline", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view());
    vi.spyOn(backend, "updateSkill").mockRejectedValue(new BackendError("Publish a new version to change this skill.", 409, "needs_new_version"));
    render(<SectionSourcesEditor skill={skill} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
    await waitFor(() => screen.getByLabelText("Sources"));
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Protocol" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Publish a new version");
  });

  it("says a section of another kind reads no sources, with no editor", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view({ section_id: "study-title", kind: "input", reads_sources: false, declared: [], source_mapping: [], uploads: [] }));
    render(<SectionSourcesEditor skill={skill} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study title" }));
    await waitFor(() => expect(screen.getByText(/reads no sources/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Save sources" })).toBeNull();
  });
});

describe("saving from a stale card", () => {
  const two = [
    { name: "Study summary", content: "**Expectation:** Summarise.\n**Sources:** Protocol" },
    { name: "Safety", content: "**Expectation:** Safety.\n**Sources:** Safety report" },
  ];
  const stale = { id: "s1", owner: "maya.patel@example.invalid", version: "v1", sections: two } as unknown as SkillDetail;
  const forSection = (id: string, heading: string, declared: string[]) => view({ section_id: id, heading, declared, source_mapping: [], uploads: [], unmatched_declared: [], unmatched_mapping: [] });

  it("rebuilds the list from the skill as it stands, so a second save keeps the first save's change", async () => {
    vi.spyOn(backend, "skillSectionSources").mockImplementation(async (_id, sectionId) =>
      sectionId === "study-summary" ? forSection("study-summary", "Study summary", ["Protocol"]) : forSection("safety", "Safety", ["Safety report"]),
    );
    const patched = { ...stale, sections: [{ ...two[0], content: "**Expectation:** Summarise.\n**Sources:** Protocol, Synopsis" }, two[1]] } as unknown as SkillDetail;
    const current = vi.spyOn(backend, "getSkill").mockResolvedValueOnce(stale).mockResolvedValue(patched);
    const patch = vi.spyOn(backend, "updateSkill").mockResolvedValue(patched);
    render(<SectionSourcesEditor skill={stale} busy={false} onSaved={() => undefined} />);
    for (const [name, value] of [["Study summary", "Protocol\nSynopsis"], ["Safety", "Safety report\nAdverse events"]] as const) {
      fireEvent.click(screen.getByRole("button", { name: `Sources of ${name}` }));
      await waitFor(() => expect(screen.getAllByLabelText("Sources").length).toBeGreaterThan(0));
      const field = screen.getAllByLabelText("Sources").at(-1)!;
      fireEvent.change(field, { target: { value } });
      fireEvent.click(screen.getAllByRole("button", { name: "Save sources" }).at(-1)!);
      await waitFor(() => expect(patch.mock.calls.length).toBe(name === "Study summary" ? 1 : 2));
    }
    expect(current).toHaveBeenCalledTimes(2);
    // The second PATCH carries the first save's change, though the card's own props never had it.
    const second = patch.mock.calls[1][1].sections!;
    expect(second[0].content).toContain("Protocol, Synopsis");
    expect(second[1].content).toContain("**Sources:** Safety report, Adverse events");
  });

  it("refuses with a plain message when the section is no longer there, and sends nothing", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(forSection("study-summary", "Study summary", ["Protocol"]));
    vi.spyOn(backend, "getSkill").mockResolvedValue({ ...stale, sections: [two[1]] } as unknown as SkillDetail);
    const patch = vi.spyOn(backend, "updateSkill");
    render(<SectionSourcesEditor skill={stale} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
    await waitFor(() => screen.getByLabelText("Sources"));
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Other" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed since the page loaded");
    expect(patch).not.toHaveBeenCalled();
  });

  it("findSection locates a section by id, occurrence and name", () => {
    const dup = [{ name: "Safety", content: "a" }, { name: "Safety!", content: "b" }, { name: "PK/PD", content: "c" }];
    expect(findSection(dup, "safety", 0, "Safety")).toBe(0);
    expect(findSection(dup, "safety", 1, "Safety!")).toBe(1);
    expect(findSection(dup, "safety", 1, "Safety")).toBe(-1);
    expect(findSection(dup, "safety", 2, "Safety")).toBe(-1);
    expect(findSection(dup, "pk-pd", 0, "PK/PD")).toBe(2);
  });
});

describe("two sections whose names give one id", () => {
  const dup = [
    { name: "Safety", content: "**Expectation:** One.\n**Sources:** Safety report" },
    { name: "Safety!", content: "**Expectation:** Two.\n**Sources:** Investigator brochure" },
  ];
  const both = { id: "s1", owner: "maya.patel@example.invalid", version: "v1", sections: dup } as unknown as SkillDetail;

  it("asks the server for each by its place, keeps the rows apart, and says the names collide", async () => {
    const read = vi.spyOn(backend, "skillSectionSources").mockImplementation(async (_id, _section, occurrence) =>
      view({ section_id: "safety", heading: occurrence === 1 ? "Safety!" : "Safety", declared: [occurrence === 1 ? "Investigator brochure" : "Safety report"], source_mapping: [], uploads: [], unmatched_declared: [], unmatched_mapping: [] }),
    );
    vi.spyOn(backend, "getSkill").mockResolvedValue(both);
    const patch = vi.spyOn(backend, "updateSkill").mockResolvedValue(both);
    render(<SectionSourcesEditor skill={both} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Safety!" }));
    await waitFor(() => expect((screen.getByLabelText("Sources") as HTMLTextAreaElement).value).toBe("Investigator brochure"));
    expect(read).toHaveBeenCalledWith("s1", "safety", 1);
    expect(screen.getByText(/same identifier as this one/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Safety addendum" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    await waitFor(() => expect(patch).toHaveBeenCalled());
    const sent = patch.mock.calls[0][1].sections!;
    expect(sent[0]).toBe(dup[0]);
    expect(sent[1].content).toBe("**Expectation:** Two.\n**Sources:** Safety addendum");
  });

  it("does not enable Save when the server answered for a section with another name", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view({ section_id: "safety", heading: "Safety", declared: ["Safety report"], source_mapping: [], uploads: [], unmatched_declared: [], unmatched_mapping: [] }));
    render(<SectionSourcesEditor skill={both} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Safety!" }));
    await waitFor(() => screen.getByLabelText("Sources"));
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Changed" } });
    expect(screen.getByRole("alert").textContent).toContain("belong to a section called Safety, not Safety!");
    expect((screen.getByRole("button", { name: "Save sources" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a section changed by someone else while the panel was open", () => {
  const forView = (declared: string[], mapping: string[] = []) => view({ declared, source_mapping: mapping, uploads: [], unmatched_declared: [], unmatched_mapping: [] });
  const open = async () => {
    render(<SectionSourcesEditor skill={skill} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
    await waitFor(() => screen.getByLabelText("Sources"));
  };

  it("sends nothing, shows the current values, and loads them on request", async () => {
    const read = vi.spyOn(backend, "skillSectionSources").mockResolvedValueOnce(forView(["Clinical study report", "Protocol"], ["Synopsis"])).mockResolvedValue(forView(["Clinical study report", "Protocol", "Addendum"], ["Synopsis"]));
    const changedElsewhere = { ...skill, row_version: 4, sections: [{ ...SECTIONS[0], content: "**Expectation:** Summarise the study.\n**Sources:** Clinical study report, Protocol, Addendum" }, SECTIONS[1]] } as unknown as SkillDetail;
    vi.spyOn(backend, "getSkill").mockResolvedValue(changedElsewhere);
    const patch = vi.spyOn(backend, "updateSkill");
    await open();
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Protocol" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    const alert = await screen.findByText(/changed since you opened it/);
    expect(alert.closest("[role=alert]")?.textContent).toContain("Sources: Clinical study report, Protocol, Addendum");
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Load the current values" }));
    await waitFor(() => expect((screen.getByLabelText("Sources") as HTMLTextAreaElement).value).toBe("Clinical study report\nProtocol\nAddendum"));
    expect(read.mock.calls.length).toBeGreaterThan(1);
  });

  it("refuses when the mapping alone changed", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValueOnce(forView(["Clinical study report", "Protocol"], ["Synopsis"])).mockResolvedValue(forView(["Clinical study report", "Protocol"], ["Synopsis", "Appendix"]));
    vi.spyOn(backend, "getSkill").mockResolvedValue({ ...skill, sections: [{ ...SECTIONS[0], metadata: { human_review_trigger: "Any death", source_mapping: [{ source: "Synopsis" }, { source: "Appendix" }] } }, SECTIONS[1]] } as unknown as SkillDetail);
    const patch = vi.spyOn(backend, "updateSkill");
    await open();
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Protocol" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    await screen.findByText(/changed since you opened it/);
    expect(patch).not.toHaveBeenCalled();
  });

  it("sends the row version it re-read, and shows the server's refusal when the skill moved on after that", async () => {
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(forView(["Clinical study report", "Protocol"], ["Synopsis"]));
    vi.spyOn(backend, "getSkill").mockResolvedValue({ ...skill, row_version: 7 } as unknown as SkillDetail);
    const patch = vi.spyOn(backend, "updateSkill").mockRejectedValue(new BackendError("This skill changed since it was read. Reload it and try again.", 409, "stale_skill"));
    await open();
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Protocol" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed since it was read");
    expect(patch.mock.calls[0][1].expected_row_version).toBe(7);
  });

  it("refuses when two sections with the same name were swapped by another writer", async () => {
    const twins = [
      { name: "Safety", content: "**Expectation:** One.\n**Sources:** Safety report" },
      { name: "Safety", content: "**Expectation:** Two.\n**Sources:** Investigator brochure" },
    ];
    const mine = { id: "s1", owner: "maya.patel@example.invalid", version: "v1", sections: twins } as unknown as SkillDetail;
    vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view({ section_id: "safety", heading: "Safety", declared: ["Investigator brochure"], source_mapping: [], uploads: [], unmatched_declared: [], unmatched_mapping: [] }));
    vi.spyOn(backend, "getSkill").mockResolvedValue({ ...mine, sections: [twins[1], twins[0]] } as unknown as SkillDetail);
    const patch = vi.spyOn(backend, "updateSkill");
    render(<SectionSourcesEditor skill={mine} busy={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Sources of Safety" })[1]);
    await waitFor(() => screen.getByLabelText("Sources"));
    fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Addendum" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    await screen.findByText(/changed since you opened it/);
    expect(patch).not.toHaveBeenCalled();
  });
});

describe("a Sources line in any of the forms the skill's readers accept", () => {
  for (const line of ["Sources: Clinical study report, Protocol", "**Sources**: Clinical study report, Protocol", "*Sources:* Clinical study report, Protocol", "**Source:** Clinical study report, Protocol"]) {
    it(`saves ${JSON.stringify(line)} and writes it back as **Sources:**`, async () => {
      const content = `**Expectation:** Summarise the study.\n${line}`;
      const own = { id: "s1", owner: "maya.patel@example.invalid", version: "v1", sections: [{ name: "Study summary", content }] } as unknown as SkillDetail;
      // The server reads the same two sources from every form.
      vi.spyOn(backend, "skillSectionSources").mockResolvedValue(view({ declared: ["Clinical study report", "Protocol"], source_mapping: [], uploads: [], unmatched_declared: [], unmatched_mapping: [] }));
      vi.spyOn(backend, "getSkill").mockResolvedValue(own);
      const patch = vi.spyOn(backend, "updateSkill").mockResolvedValue(own);
      render(<SectionSourcesEditor skill={own} busy={false} onSaved={() => undefined} />);
      fireEvent.click(screen.getByRole("button", { name: "Sources of Study summary" }));
      await waitFor(() => screen.getByLabelText("Sources"));
      fireEvent.change(screen.getByLabelText("Sources"), { target: { value: "Protocol" } });
      fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
      await waitFor(() => expect(patch).toHaveBeenCalled());
      expect(screen.queryByText(/changed since you opened it/)).toBeNull();
      expect(patch.mock.calls[0][1].sections![0].content).toBe("**Expectation:** Summarise the study.\n**Sources:** Protocol");
    });
  }
});
