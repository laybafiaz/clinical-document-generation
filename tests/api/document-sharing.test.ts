import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { GET as listDocuments, POST as createDocument } from "../../src/app/api/documents/route";
import { DELETE as deleteDocument, GET as readDocument } from "../../src/app/api/documents/[id]/route";
import { GET as readSharing } from "../../src/app/api/documents/[id]/sharing/route";
import { POST as invite } from "../../src/app/api/documents/[id]/collaborators/route";
import { DELETE as removeAuthor } from "../../src/app/api/documents/[id]/collaborators/[email]/route";
import { PUT as setLocks } from "../../src/app/api/documents/[id]/locks/route";
import { GET as invitees } from "../../src/app/api/documents/[id]/invitees/route";
import { POST as unitAction } from "../../src/app/api/units/[unitId]/action/route";
import { GET as notifications } from "../../src/app/api/notifications/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let docId: string;

const SECTIONS = ["Background", "Methods", "Results"].map((name) => ({
  name,
  content: `**Expectation:** Write the ${name.toLowerCase()}.`,
}));

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore() });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "csr-shared",
      name: "CSR",
      owner: roster.maya.email,
      status: "published",
      sections: SECTIONS,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
  const created = await createDocument(
    request("/api/documents", "POST", roster.cookie(roster.sarah), {
      skillId: "csr-shared",
      title: "Shared CSR",
      sourceIds: [],
      modelId: "mock",
    }),
  );
  docId = (await created.json()).doc.id;
});
afterEach(() => setDeps(undefined));

const at = (id = docId) => ({ params: Promise.resolve({ id }) });
const share = (cookie: string, body: unknown) =>
  invite(request(`/api/documents/${docId}/collaborators`, "POST", cookie, body), at());
const lock = (cookie: string, sectionIds: string[]) =>
  setLocks(request(`/api/documents/${docId}/locks`, "PUT", cookie, { section_ids: sectionIds }), at());
const sharing = async (cookie: string) => readSharing(request(`/api/documents/${docId}/sharing`, "GET", cookie), at());
const edit = (cookie: string, sectionId: string) => {
  const unitId = `${docId}:${sectionId}`;
  return unitAction(
    request(`/api/units/${encodeURIComponent(unitId)}/action`, "POST", cookie, {
      type: "FILL_PLACEHOLDER",
      after: `Written by a test for ${sectionId}.`,
    }),
    { params: Promise.resolve({ unitId: encodeURIComponent(unitId) }) },
  );
};

describe("inviting additional authors to a document", () => {
  it("lets the author find, invite and notify another Document Author for chosen sections", async () => {
    const sarah = roster.cookie(roster.sarah);
    const found = await (await invitees(request(`/api/documents/${docId}/invitees?q=sam`, "GET", sarah), at())).json();
    expect(found.users.map((u: { email: string }) => u.email)).toEqual([roster.sam.email]);

    const res = await share(sarah, { email: roster.sam.email, section_ids: ["methods"] });
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.collaborators).toEqual([
      expect.objectContaining({
        email: roster.sam.email,
        scope: "sections",
        section_ids: ["methods"],
        invited_by: roster.sarah.email,
      }),
    ]);
    expect(view.me).toEqual({ role: "owner", editable_section_ids: ["background", "methods", "results"] });

    const inbox = await (await notifications(request("/api/notifications", "GET", roster.cookie(roster.sam)))).json();
    const notice = inbox.items.find((item: { title: string }) => item.title === "Invited to author");
    expect(notice).toMatchObject({ href: `/docgen/${docId}` });
    expect(notice.body).toContain("Methods");
  });

  it("gives the invited author the document, but only their sections to change", async () => {
    await share(roster.cookie(roster.sarah), { email: roster.sam.email, section_ids: ["methods"] });
    const sam = roster.cookie(roster.sam);

    const listed = await (await listDocuments(request("/api/documents", "GET", sam))).json();
    expect(listed.documents.map((d: { doc: { id: string } }) => d.doc.id)).toContain(docId);
    expect((await readDocument(request(`/api/documents/${docId}`, "GET", sam), at())).status).toBe(200);
    expect((await (await sharing(sam)).json()).me).toEqual({ role: "collaborator", editable_section_ids: ["methods"] });

    expect((await edit(sam, "methods")).status).toBe(200);
    const other = await edit(sam, "background");
    expect([other.status, (await other.json()).error]).toEqual([403, "This section is not assigned to you."]);

    expect((await deleteDocument(request(`/api/documents/${docId}`, "DELETE", sam), at())).status).toBe(404);
  });

  it("locks a section against invited authors, never against the document's author", async () => {
    const sarah = roster.cookie(roster.sarah);
    await share(sarah, { email: roster.sam.email });
    expect((await (await sharing(roster.cookie(roster.sam))).json()).me.editable_section_ids).toEqual([
      "background",
      "methods",
      "results",
    ]);

    expect((await lock(sarah, ["results"])).status).toBe(200);
    const locked = await edit(roster.cookie(roster.sam), "results");
    expect([locked.status, (await locked.json()).error]).toEqual([
      403,
      "This section is locked by the document's author.",
    ]);
    expect((await edit(roster.cookie(roster.sam), "methods")).status).toBe(200);
    expect((await edit(sarah, "results")).status).toBe(200);
  });

  it("takes the document away when the author removes an invited author", async () => {
    const sarah = roster.cookie(roster.sarah);
    await share(sarah, { email: roster.sam.email });
    const removed = await removeAuthor(
      request(`/api/documents/${docId}/collaborators/${encodeURIComponent(roster.sam.email)}`, "DELETE", sarah),
      withParams({ id: docId, email: encodeURIComponent(roster.sam.email) }),
    );
    expect((await removed.json()).collaborators).toEqual([]);
    expect(
      (await readDocument(request(`/api/documents/${docId}`, "GET", roster.cookie(roster.sam)), at())).status,
    ).toBe(404);
    expect((await edit(roster.cookie(roster.sam), "methods")).status).toBe(404);
  });

  it("refuses an invite from anyone but the author, of anyone but a Document Author, or to an unknown section", async () => {
    const sarah = roster.cookie(roster.sarah);
    expect((await share(roster.cookie(roster.sam), { email: roster.sam.email })).status).toBe(404);
    expect((await share(roster.cookie(roster.jordan), { email: roster.sam.email })).status).toBe(403);

    const skillsCreator = await share(sarah, { email: roster.maya.email });
    expect([skillsCreator.status, (await skillsCreator.json()).error.code]).toEqual([422, "not_a_document_author"]);
    const self = await share(sarah, { email: roster.sarah.email });
    expect((await self.json()).error.code).toBe("already_author");
    const nobody = await share(sarah, { email: "nobody@example.com" });
    expect((await nobody.json()).error.code).toBe("unknown_user");
    const section = await share(sarah, { email: roster.sam.email, section_ids: ["appendix"] });
    expect([section.status, (await section.json()).error.code]).toEqual([422, "unknown_section"]);
    const badLock = await lock(sarah, ["appendix"]);
    expect((await badLock.json()).error.code).toBe("unknown_section");
  });
});
