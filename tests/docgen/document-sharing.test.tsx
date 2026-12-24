import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SharingPanel, type SharingPanelProps } from "@/components/DocumentSharing";
import { ReviewDrawer } from "@/components/ReviewDrawer";
import { SectionTree } from "@/components/SectionTree";
import { LOCKED_MESSAGE, type SharingView } from "@/lib/client/documentSharing";
import type { SkillSection, Unit } from "@/lib/types";

const noop = () => {};
const sharing: SharingView = {
  collaborators: [
    { email: "sam@example.com", name: "Sam Rivera", scope: "sections", section_ids: ["methods"], invited_by: "sarah@example.com", invited_at: "2026-10-07T12:00:00.000Z" },
    { email: "lee@example.com", name: "Lee Park", scope: "document", section_ids: [], invited_by: "sarah@example.com", invited_at: "2026-10-07T12:00:00.000Z" },
  ],
  locked_section_ids: ["results"],
  sections: [
    { id: "methods", heading: "Methods" },
    { id: "results", heading: "Results" },
  ],
  me: { role: "owner", editable_section_ids: ["methods", "results"] },
};

const panel = (props: Partial<SharingPanelProps> = {}) =>
  renderToStaticMarkup(
    <SharingPanel
      sharing={sharing}
      query=""
      results={[
        { email: "sam@example.com", name: "Sam Rivera", invited: true },
        { email: "ana@example.com", name: "Ana Diaz", invited: false },
      ]}
      searchError={null}
      invitee={null}
      wholeDocument
      picked={[]}
      busy={null}
      error={null}
      confirming={null}
      onQuery={noop}
      onChoose={noop}
      onEdit={noop}
      onWholeDocument={noop}
      onToggleSection={noop}
      onInvite={noop}
      onCancelInvite={noop}
      onAskRemove={noop}
      onCancelRemove={noop}
      onRemove={noop}
      onToggleLock={noop}
      {...props}
    />
  );

describe("the Share dialog", () => {
  it("searches Document Authors and offers Invite, or Change for someone already invited", () => {
    const html = panel();
    expect(html).toContain("Search Document Authors by name or email");
    expect(html).toMatch(/Ana Diaz[\s\S]*?>Invite</);
    expect(html).toMatch(/Sam Rivera[\s\S]*?>Change</);
  });

  it("asks for the whole document or chosen sections before sending", () => {
    const whole = panel({ invitee: { email: "ana@example.com", name: "Ana Diaz" } });
    expect(whole).toContain("Whole document");
    expect(whole).toContain("Specific sections");
    expect(whole).toContain("Send Invite");
    expect(whole).not.toContain("Sections to assign");

    const some = panel({ invitee: { email: "ana@example.com", name: "Ana Diaz" }, wholeDocument: false, picked: [] });
    expect(some).toContain("Sections to assign");
    expect(some).toMatch(/<button[^>]*disabled=""[^>]*>Send Invite/);

    const again = panel({ invitee: { email: "sam@example.com", name: "Sam Rivera" }, wholeDocument: false, picked: ["methods"] });
    expect(again).toContain("Update Sections");
    expect(again).not.toMatch(/disabled=""[^>]*>Update Sections/);
  });

  it("never offers a locked section to anyone, nor lists it as theirs", () => {
    const sections = (html: string) => html.match(/aria-label="Sections to assign"[\s\S]*?<\/ul>/)?.[0] ?? "";
    const some = panel({ invitee: { email: "ana@example.com", name: "Ana Diaz" }, wholeDocument: false, picked: [] });
    expect(sections(some)).toContain("Methods");
    expect(sections(some)).not.toContain("Results");
    expect(some).toContain("Locked sections are left out: only you can change them.");

    const onlyLocked = panel({ invitee: { email: "ana@example.com", name: "Ana Diaz" }, wholeDocument: false, picked: ["results"] });
    expect(onlyLocked).toMatch(/<button[^>]*disabled=""[^>]*>Send Invite/);

    const allLocked = { ...sharing, locked_section_ids: ["methods", "results"] };
    const none = panel({ sharing: allLocked, invitee: { email: "ana@example.com", name: "Ana Diaz" }, wholeDocument: false, picked: [] });
    expect(none).not.toContain("Sections to assign");
    expect(none).toContain("Every section is locked. Unlock one under Section locks to assign it.");
    expect(panel({ sharing: allLocked })).toMatch(/Sam Rivera[\s\S]*?No sections/);
  });

  it("lists invited authors with their sections and a remove button", () => {
    const html = panel();
    expect(html).toContain("Invited authors (2)");
    expect(html).toMatch(/Sam Rivera[\s\S]*?Methods/);
    expect(html).toMatch(/Lee Park[\s\S]*?Whole document/);
    expect(panel({ confirming: "sam@example.com" })).toContain("Remove?");
  });

  it("shows a lock toggle on each section", () => {
    const html = panel();
    expect(html).toMatch(/aria-label="Lock Results"[^>]*checked=""|checked=""[^>]*aria-label="Lock Results"/);
    expect(html).not.toMatch(/aria-label="Lock Methods"[^>]*checked=""|checked=""[^>]*aria-label="Lock Methods"/);
  });

  it("shows the server's refusal", () => {
    expect(panel({ error: "Only Document Authors can be invited to write a document." })).toContain('role="alert"');
  });
});

const unit: Unit = {
  id: "u1",
  docId: "doc-1",
  sectionId: "results",
  heading: "Results",
  contentMd: "Text",
  status: "FILLED_CITED",
  confidence: 0.9,
  citations: [],
  modelId: "gemini-3.1-flash-lite",
  skillRev: "1",
  version: 1,
  updatedAt: "2026-10-07T12:00:00.000Z",
};

describe("an invited author's view", () => {
  it("hides the drawer's actions on a section they may not change", () => {
    const blocked = renderToStaticMarkup(<ReviewDrawer unit={unit} busy={false} onClose={noop} onAction={async () => {}} blocked={LOCKED_MESSAGE} />);
    expect(blocked).toContain("locked by the document&#x27;s author");
    expect(blocked).not.toContain(">Override<");
    const open = renderToStaticMarkup(<ReviewDrawer unit={unit} busy={false} onClose={noop} onAction={async () => {}} />);
    expect(open).toContain(">Override<");
  });

  it("marks their sections and the locked ones in the section list", () => {
    const sections = [
      { id: "methods", heading: "Methods", sources: [] },
      { id: "results", heading: "Results", sources: [] },
    ] as unknown as SkillSection[];
    const html = renderToStaticMarkup(
      <SectionTree
        sections={sections}
        units={{}}
        inFlight={new Set()}
        activeSectionId={null}
        showStatus
        showFilters={false}
        filter={null}
        onFilterChange={noop}
        onSelect={noop}
        tags={{ methods: "Yours", results: "Locked" }}
      />
    );
    expect(html).toMatch(/Methods<\/span><span[^>]*>Yours/);
    expect(html).toMatch(/Results<\/span><span[^>]*>Locked/);
  });
});
