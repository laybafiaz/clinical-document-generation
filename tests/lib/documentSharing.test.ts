import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getSharing,
  inviteAuthor,
  LOCKED_MESSAGE,
  NOT_ASSIGNED_MESSAGE,
  READER_MESSAGE,
  removeAuthor,
  scopeLabel,
  searchInvitees,
  sectionBlock,
  setSectionLocks,
  sharingNotice,
  type Collaborator,
  type SharingView,
} from "@/lib/client/documentSharing";
import { BackendError } from "@/lib/client/backend";

const sections = [
  { id: "intro", heading: "Introduction" },
  { id: "methods", heading: "Methods" },
  { id: "results", heading: "Results" },
];

const view = (me: SharingView["me"], change: Partial<SharingView> = {}): SharingView => ({
  collaborators: [],
  locked_section_ids: ["results"],
  sections,
  me,
  ...change,
});

const person = (change: Partial<Collaborator> = {}): Collaborator => ({
  email: "sam@example.com",
  name: "Sam",
  scope: "sections",
  section_ids: ["methods"],
  invited_by: "sarah@example.com",
  invited_at: "2026-10-07T12:00:00.000Z",
  ...change,
});

afterEach(() => vi.unstubAllGlobals());

describe("what the signed-in person may change", () => {
  it("leaves the page as it was when there is no sharing view", () => {
    expect(sectionBlock(null, "intro")).toBeNull();
    expect(sharingNotice(null)).toBeNull();
  });

  it("lets the document's author change every section, locked or not", () => {
    const owner = view({ role: "owner", editable_section_ids: ["intro", "methods", "results"] });
    expect(sectionBlock(owner, "results")).toBeNull();
    expect(sharingNotice(owner)).toBeNull();
  });

  it("tells an invited author why a section is closed, in the server's words", () => {
    const invited = view({ role: "collaborator", editable_section_ids: ["methods"] });
    expect(sectionBlock(invited, "methods")).toBeNull();
    expect(sectionBlock(invited, "results")).toBe(LOCKED_MESSAGE);
    expect(sectionBlock(invited, "intro")).toBe(NOT_ASSIGNED_MESSAGE);
    expect(sharingNotice(invited)).toContain("marked Yours");
    expect(sharingNotice(view({ role: "collaborator", editable_section_ids: [] }))).toContain("none of its sections");
  });

  it("keeps a Business Administrator to reading", () => {
    const reader = view({ role: "reader", editable_section_ids: [] });
    expect(sectionBlock(reader, "intro")).toBe(READER_MESSAGE);
    expect(sharingNotice(reader)).toBe(READER_MESSAGE);
  });

  it("names what an invited author was given", () => {
    expect(scopeLabel(person({ scope: "document", section_ids: [] }), sections)).toBe("Whole document");
    expect(scopeLabel(person({ section_ids: ["results", "intro"] }), sections)).toBe("Introduction, Results");
    expect(scopeLabel(person({ section_ids: ["gone"] }), sections)).toBe("No sections");
  });
});

describe("the sharing calls", () => {
  it("sends each request to Dani's endpoints with the right method and body", async () => {
    const shared = view({ role: "owner", editable_section_ids: [] });
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      void init;
      return Response.json(url.includes("/invitees") ? { users: [{ email: "sam@example.com", name: "Sam", invited: false }] } : shared);
    });
    vi.stubGlobal("fetch", fetch);

    await expect(getSharing("doc-1")).resolves.toEqual(shared);
    await expect(searchInvitees("doc-1", " sam c ")).resolves.toHaveLength(1);
    await inviteAuthor("doc-1", "sam@example.com", ["methods"]);
    await inviteAuthor("doc-1", "sam@example.com", []);
    await removeAuthor("doc-1", "sam+x@example.com");
    await setSectionLocks("doc-1", ["results"]);

    const calls = fetch.mock.calls.map(([url, init]) => ({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined }));
    expect(calls).toEqual([
      { url: "/api/documents/doc-1/sharing", method: "GET", body: undefined },
      { url: "/api/documents/doc-1/invitees?q=sam%20c", method: "GET", body: undefined },
      { url: "/api/documents/doc-1/collaborators", method: "POST", body: { email: "sam@example.com", section_ids: ["methods"] } },
      { url: "/api/documents/doc-1/collaborators", method: "POST", body: { email: "sam@example.com", section_ids: [] } },
      { url: "/api/documents/doc-1/collaborators/sam%2Bx%40example.com", method: "DELETE", body: undefined },
      { url: "/api/documents/doc-1/locks", method: "PUT", body: { section_ids: ["results"] } },
    ]);
    expect((fetch.mock.calls[2][1]?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("surfaces a refusal's code and message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: { code: "not_a_document_author", message: "Only Document Authors can be invited to write a document." } }, { status: 422 }),
      ),
    );
    const err = await inviteAuthor("doc-1", "maya@example.com", []).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect(err).toMatchObject({ status: 422, code: "not_a_document_author", message: "Only Document Authors can be invited to write a document." });
  });
});
