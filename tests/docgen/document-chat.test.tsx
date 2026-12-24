import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatItem, ChatUploads, DocumentChat, type ChatMessage } from "@/components/DocumentChat";
import type { DocumentFilesState } from "@/components/DocumentFiles";
import type { UploadItem } from "@/lib/client/documentFiles";
import type { Skill, Unit } from "@/lib/types";

const skill: Skill = { id: "dose", version: "1.0", title: "Dose", raw: "", sections: [{ id: "s1", heading: "Background", expectation: "", sources: [], contentHash: "" }] };
const noop = () => {};
const item = (value: ChatMessage, locked = false) =>
  renderToStaticMarkup(
    <ChatItem item={value} locked={locked} onApply={noop} onDiscard={noop} onToggleEvidence={noop} onUseEvidence={noop} onConfirm={noop} />
  );

describe("the document chat", () => {
  it("opens with what it can do, and waits while a generation runs", () => {
    const open = renderToStaticMarkup(
      <DocumentChat skill={skill} units={{}} activeSectionId={null} disabled={false} onSelectSection={noop} onAction={async (u) => u} onRegenerate={noop} />
    );
    expect(open).toContain("Ask for a change to one section at a time.");
    expect(open).toContain("nothing is saved until you press Apply");
    expect(open).toContain("Flag and regenerate act straight away.");
    expect(open).toContain("To approve a section, press Accept in its review panel.");
    expect(open).toContain('placeholder="Ask for a change to a section…"');
    const waiting = renderToStaticMarkup(
      <DocumentChat skill={skill} units={{}} activeSectionId={null} disabled onSelectSection={noop} onAction={async (u) => u} onRegenerate={noop} />
    );
    expect(waiting).toContain('placeholder="Waiting for generation to finish…"');
    expect(waiting).toMatch(/<textarea[^>]*disabled=""/);
  });

  it("offers Apply and Discard on a ready draft only, and marks a saved one", () => {
    const draft: ChatMessage = { id: 1, role: "draft", sectionId: "s1", heading: "Background", text: "New text.", notes: "n", baseVersion: 2, status: "ready" };
    expect(item(draft)).toContain("Draft for Background");
    expect(item(draft)).toContain(">Apply</button>");
    expect(item(draft)).toContain(">Discard</button>");
    expect(item({ ...draft, status: "streaming", text: "" })).toContain("Writing…");
    expect(item({ ...draft, status: "streaming" })).not.toContain(">Apply</button>");
    const saved = item({ ...draft, status: "applied" });
    expect(saved).toContain("Draft for Background · saved");
    expect(saved).not.toContain(">Apply</button>");
  });

  it("labels a draft from the offline model as a mock", () => {
    const draft: ChatMessage = { id: 1, role: "draft", sectionId: "s1", heading: "Background", text: "Shorter. (mock model)", notes: "n", baseVersion: 2, status: "ready" };
    expect(item(draft)).not.toContain("Mock draft");
    expect(item({ ...draft, mock: true })).toContain("Mock draft: the offline model only restates your request.");
  });

  it("lists evidence with a checkbox each, and rewrites only from what is ticked", () => {
    const evidence: ChatMessage = {
      id: 2,
      role: "evidence",
      sectionId: "s1",
      heading: "Background",
      query: "dosing",
      chosen: [0],
      used: false,
      items: [
        { assetId: "csr", title: "CSR", kind: "evidence", page: 4, locator: "CSR p.4", excerpt: "12 patients were under 6.", score: 0.9, retriever: "rag" },
        { assetId: "csr", title: "CSR", kind: "evidence", page: 9, locator: "CSR p.9", excerpt: "Renal data.", score: 0.5, retriever: "rag" },
      ],
    };
    const markup = item(evidence);
    expect(markup).toContain("Evidence for Background");
    expect(markup).toContain("CSR p.4");
    expect(markup.match(/type="checkbox"/g)).toHaveLength(2);
    expect(markup.match(/checked=""/g)).toHaveLength(1);
    expect(markup).toMatch(/<button[^>]*>Rewrite With Chosen Evidence<\/button>/);
    expect(item({ ...evidence, chosen: [] })).toMatch(/<button[^>]*disabled=""[^>]*>Rewrite With Chosen Evidence/);
    expect(item({ ...evidence, used: true })).not.toContain("Rewrite With Chosen Evidence");
  });

  it("asks which section to change when the message names one other than the selected section", () => {
    const confirm: ChatMessage = {
      id: 4,
      role: "confirm",
      request: "shorten section 2",
      named: { id: "s2", heading: "Dose Table" },
      selected: { id: "s1", heading: "Background" },
      resolved: false,
    };
    const markup = item(confirm);
    expect(markup).toContain("Your message mentions Dose Table, but Background is selected.");
    expect(markup).toContain(">Use Dose Table</button>");
    expect(markup).toContain(">Use Background</button>");
    expect(item({ ...confirm, resolved: true })).not.toContain("</button>");
  });

  it("shows why a section cannot be changed in place of Apply and Rewrite", () => {
    const locked = "This section is locked by the document's author.";
    const blocked = (value: ChatMessage) =>
      renderToStaticMarkup(
        <ChatItem item={value} locked={false} blocked={locked} onApply={noop} onDiscard={noop} onToggleEvidence={noop} onUseEvidence={noop} onConfirm={noop} />
      );
    const draft: ChatMessage = { id: 1, role: "draft", sectionId: "s1", heading: "Background", text: "New text.", notes: "n", baseVersion: 2, status: "ready" };
    const markup = blocked(draft);
    expect(markup).toContain("This section is locked by the document&#x27;s author.");
    expect(markup).not.toContain(">Apply</button>");
    expect(markup).not.toContain(">Discard</button>");
    const evidence: ChatMessage = {
      id: 2,
      role: "evidence",
      sectionId: "s1",
      heading: "Background",
      query: "dosing",
      chosen: [0],
      used: false,
      items: [{ assetId: "csr", title: "CSR", kind: "evidence", page: 4, locator: "CSR p.4", excerpt: "12 patients.", score: 0.9, retriever: "rag" }],
    };
    expect(blocked(evidence)).toContain("CSR p.4");
    expect(blocked(evidence)).not.toContain("Rewrite With Chosen Evidence");
    expect(blocked(evidence)).toContain('role="note"');
  });

  it("shows a failure as an alert", () => {
    expect(item({ id: 3, role: "agent", text: "Model unavailable", error: true })).toContain('role="alert"');
  });

  it("opens the document's files from the + beside the message box, for those who may see them", () => {
    const props = { skill, units: {}, activeSectionId: null, disabled: false, onSelectSection: noop, onAction: async (u: Unit) => u, onRegenerate: noop };
    const state = (canEdit: boolean): DocumentFilesState => ({
      canEdit,
      canView: true,
      files: null,
      loadError: null,
      actionError: null,
      uploads: [],
      confirming: null,
      removing: null,
      load: noop,
      addFiles: noop,
      resolveConflict: noop,
      dismiss: noop,
      clearFinished: noop,
      askRemove: noop,
      cancelRemove: noop,
      remove: noop,
    });
    const plain = renderToStaticMarkup(<DocumentChat {...props} />);
    expect(plain).not.toContain('class="ai-attach"');
    expect(plain).not.toContain("Press +");

    const owner = renderToStaticMarkup(<DocumentChat {...props} files={{ docId: "d1", state: state(true) }} />);
    expect(owner).toMatch(/<button[^>]*class="ai-attach"[^>]*aria-label="Add or manage this document&#x27;s files"/);
    expect(owner).toContain("Press + to add, view or remove this document&#x27;s files, or drop files here.");
    expect(owner).not.toContain('role="dialog"');

    const viewer = renderToStaticMarkup(<DocumentChat {...props} files={{ docId: "d1", state: state(false) }} />);
    expect(viewer).toMatch(/aria-label="View this document&#x27;s files"/);
    expect(viewer).toContain("Press + to view this document&#x27;s files.");
    expect(viewer).not.toContain("drop files here");

    const waiting = renderToStaticMarkup(<DocumentChat {...props} disabled files={{ docId: "d1", state: state(true) }} />);
    expect(waiting).not.toMatch(/<button[^>]*class="ai-attach"[^>]*disabled=""/);
  });
});

describe("the chat's file uploads", () => {
  const file = (name: string) => new File(["x"], name);
  const upload = (key: number, status: UploadItem["status"], extra: Partial<UploadItem> = {}): UploadItem => ({
    key,
    file: file(`f${key}.pdf`),
    status,
    progress: 0,
    onConflict: "cancel",
    ...extra,
  });
  const chips = (uploads: UploadItem[]) => renderToStaticMarkup(<ChatUploads uploads={uploads} onResolve={noop} onDismiss={noop} />);

  it("shows nothing until a file is added", () => {
    expect(chips([])).toBe("");
  });

  it("shows each file's progress, and lets a finished or failed one be dismissed", () => {
    const markup = chips([
      upload(1, "waiting"),
      upload(2, "uploading", { progress: 0.4 }),
      upload(3, "done", { savedAs: "f3 (1).pdf" }),
      upload(4, "failed", { message: "A file can be at most 20 MB." }),
    ]);
    expect(markup).toContain("f1.pdf · waiting");
    expect(markup).toContain("f2.pdf · 40%");
    expect(markup).toContain("f3.pdf · added as f3 (1).pdf");
    expect(markup).toContain("f4.pdf · A file can be at most 20 MB.");
    expect(markup).not.toContain("Dismiss f1.pdf");
    expect(markup).not.toContain("Dismiss f2.pdf");
    expect(markup).toContain('aria-label="Dismiss f3.pdf"');
    expect(markup).toContain('aria-label="Dismiss f4.pdf"');
    expect(markup.match(/role="alert"/g)).toHaveLength(1);
    expect(markup).toContain("Generating from them is not available yet.");
  });

  it("asks whether to replace a file with the same name, or keep both", () => {
    const markup = chips([upload(1, "conflict")]);
    expect(markup).toContain("A file named f1.pdf is already uploaded. Replace it, or keep both?");
    expect(markup).toContain(">Replace</button>");
    expect(markup).toContain(">Keep Both</button>");
    expect(markup).toContain(">Cancel</button>");
  });
});
