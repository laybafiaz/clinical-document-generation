import { nativeSources } from "../support/nativeSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { store, upsertUnit } from "@/lib/store";
import { unitFromAgent } from "@/server/documents/agentGeneration";
import type { User } from "@/server/users/store";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { GET as getQuestions } from "../../src/app/api/documents/[id]/questions/route";
import { PUT as putAnswers } from "../../src/app/api/documents/[id]/answers/route";
import { GET as getDecisions, POST as postDecisions } from "../../src/app/api/documents/[id]/decisions/route";
import { GET as getPlan } from "../../src/app/api/documents/[id]/plan/route";
import { POST as libraryEvidence } from "../../src/app/api/documents/[id]/library-evidence/route";
import { POST as download } from "../../src/app/api/documents/[id]/download/route";
import { GET as exportDocument } from "../../src/app/api/documents/[id]/export/route";
import { POST as generate } from "../../src/app/api/documents/[id]/generate/route";
import { GET as readSharing } from "../../src/app/api/documents/[id]/sharing/route";
import { POST as invite } from "../../src/app/api/documents/[id]/collaborators/route";
import { DELETE as removeAuthor } from "../../src/app/api/documents/[id]/collaborators/[email]/route";
import { PUT as setLocks } from "../../src/app/api/documents/[id]/locks/route";
import { POST as unitAction } from "../../src/app/api/units/[unitId]/action/route";
import { POST as expand } from "../../src/app/api/units/[unitId]/expand/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

// DF-73 review: who may use each document route once a document has invited authors. Synthetic data only.
// Sarah writes the document; Sam is invited to Methods and Results, and Results is locked; Riley is a Document
// Author with no invitation; Jordan is a Business Administrator.

const LIBRARY_DOC = "demo-sample-handling";
const SECTIONS = ["Background", "Methods", "Results"].map((name) => ({
  name,
  content: `**Expectation:** Write the ${name.toLowerCase()}.`,
}));

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
let riley: User;
let docId: string;
const savedEnv = { AGENTS_URL: process.env.AGENTS_URL, DOCGEN_AGENTS_URL: process.env.DOCGEN_AGENTS_URL };

function placeDecision(sectionId: string, heading: string) {
  const unit = unitFromAgent(
    {
      sectionId,
      heading,
      contentMd: `[placeholder: no source in this document's packet covers ${heading}]`,
      status: "NEEDS_AUTHOR",
      note: `Nothing was retrieved for this section, so no claim was written. The expectation on record is: Write the ${heading.toLowerCase()}.`,
    },
    "1.0",
    docId,
  );
  upsertUnit({ ...unit, updatedAt: "2026-10-06T13:00:00.000Z" });
}

beforeEach(async () => {
  delete process.env.AGENTS_URL;
  delete process.env.DOCGEN_AGENTS_URL;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  deps = makeDeps(testConfig(), new MemoryDatabase(), {
    objects: new MemoryObjectStore(),
    now: () => new Date("2026-10-07T10:00:00.000Z"),
  });
  roster = await seedRoster(deps);
  riley = {
    email: "riley.okafor@example.com",
    name: "Riley Okafor",
    persona: "document-creator",
    role: "Document Author",
    initials: "RO",
    status: "active",
    sub: "",
  };
  await deps.users.append(riley, "seed");
  deps.searchV2 = nativeSources;
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "csr-roles",
      name: "CSR",
      owner: roster.maya.email,
      status: "published",
      version: "1.0",
      sections: SECTIONS,
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
  const created = await createDocument(
    request("/api/documents", "POST", roster.cookie(roster.sarah), {
      skillId: "csr-roles",
      title: "Shared CSR",
      sourceIds: [LIBRARY_DOC],
      modelId: "mock",
    }),
  );
  expect(created.status).toBe(201);
  docId = (await created.json()).doc.id;
  const sarah = roster.cookie(roster.sarah);
  expect((await share(sarah, { email: roster.sam.email, section_ids: ["methods", "results"] })).status).toBe(200);
  expect((await lock(sarah, ["results"])).status).toBe(200);
  placeDecision("methods", "Methods");
  placeDecision("results", "Results");
});
afterEach(() => {
  setDeps(undefined);
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const at = () => ({ params: Promise.resolve({ id: docId }) });
const unitAt = (sectionId: string) => ({
  params: Promise.resolve({ unitId: encodeURIComponent(`${docId}:${sectionId}`) }),
});
const unitPath = (sectionId: string) => `/api/units/${encodeURIComponent(`${docId}:${sectionId}`)}`;
const share = (cookie: string, body: unknown) =>
  invite(request(`/api/documents/${docId}/collaborators`, "POST", cookie, body), at());
const lock = (cookie: string, sectionIds: string[]) =>
  setLocks(request(`/api/documents/${docId}/locks`, "PUT", cookie, { section_ids: sectionIds }), at());
const sharingOf = async () =>
  (await readSharing(request(`/api/documents/${docId}/sharing`, "GET", roster.cookie(roster.sarah)), at())).json();
const auditOf = async () => (await deps.documents.currentOf(docId))!.document.audit;

// --- the role-by-route table ------------------------------------------------------------------------------------

type Actor = "owner" | "collaborator" | "collaborator, locked section" | "author not invited" | "Business Admin";
const ACTORS: Actor[] = [
  "owner",
  "collaborator",
  "collaborator, locked section",
  "author not invited",
  "Business Admin",
];

function cookieOf(actor: Actor): string {
  if (actor === "owner") return roster.cookie(roster.sarah);
  if (actor === "collaborator" || actor === "collaborator, locked section") return roster.cookie(roster.sam);
  if (actor === "author not invited") return roster.cookie(riley);
  return roster.cookie(roster.jordan);
}

// The section the actor works on: Results (locked) for the locked row, Methods otherwise.
const sectionOf = (actor: Actor) => (actor === "collaborator, locked section" ? "results" : "methods");

type Call = (cookie: string, sectionId: string) => Promise<Response>;

const ROUTES: Record<string, Call> = {
  "GET questions": (cookie) => getQuestions(request(`/api/documents/${docId}/questions`, "GET", cookie), at()),
  "PUT answers": (cookie) =>
    putAnswers(request(`/api/documents/${docId}/answers`, "PUT", cookie, { answers: {} }), at()),
  "GET decisions": (cookie) => getDecisions(request(`/api/documents/${docId}/decisions`, "GET", cookie), at()),
  "POST decisions": (cookie, sectionId) =>
    postDecisions(
      request(`/api/documents/${docId}/decisions`, "POST", cookie, {
        answers: [{ sectionId, option: "write_myself" }],
      }),
      at(),
    ),
  // No AGENTS_URL: 503 agents_not_configured is the first answer after the access checks.
  "GET plan": (cookie) => getPlan(request(`/api/documents/${docId}/plan`, "GET", cookie), at()),
  // No query and no section: 422 missing_query is the first answer after the access checks.
  "POST library-evidence": (cookie) =>
    libraryEvidence(request(`/api/documents/${docId}/library-evidence`, "POST", cookie, {}), at()),
  "POST download": (cookie) => download(request(`/api/documents/${docId}/download`, "POST", cookie), at()),
  "GET export": (cookie) => exportDocument(request(`/api/documents/${docId}/export?format=docx`, "GET", cookie), at()),
  "POST generate": (cookie, sectionId) =>
    generate(request(`/api/documents/${docId}/generate`, "POST", cookie, { sectionIds: [sectionId] }), at()),
  "POST unit action": (cookie, sectionId) =>
    unitAction(request(`${unitPath(sectionId)}/action`, "POST", cookie, { type: "FLAG" }), unitAt(sectionId)),
  // No notes: 400 is the first answer after the access checks, so no model is called.
  "POST unit expand": (cookie, sectionId) =>
    expand(request(`${unitPath(sectionId)}/expand`, "POST", cookie, {}), unitAt(sectionId)),
  "POST invite author": (cookie) => share(cookie, { email: riley.email }),
  "DELETE invited author": (cookie) =>
    removeAuthor(
      request(`/api/documents/${docId}/collaborators/${encodeURIComponent(roster.sam.email)}`, "DELETE", cookie),
      withParams({ id: docId, email: roster.sam.email }),
    ),
  "PUT section locks": (cookie) => lock(cookie, ["background"]),
};

// Expected status per actor, in ACTORS order: owner, collaborator, collaborator on a locked section, author not
// invited, Business Admin.
const EXPECTED: Record<keyof typeof ROUTES, [number, number, number, number, number]> = {
  "GET questions": [200, 200, 200, 404, 200],
  "PUT answers": [200, 403, 403, 404, 403],
  "GET decisions": [200, 200, 200, 404, 200],
  "POST decisions": [200, 200, 403, 404, 403],
  "GET plan": [503, 503, 503, 404, 403],
  "POST library-evidence": [422, 422, 422, 404, 403],
  "POST download": [200, 200, 200, 404, 200],
  "GET export": [200, 200, 200, 404, 403],
  "POST generate": [200, 200, 403, 404, 403],
  "POST unit action": [200, 200, 403, 404, 403],
  "POST unit expand": [400, 400, 403, 404, 403],
  "POST invite author": [200, 403, 403, 404, 403],
  "DELETE invited author": [200, 403, 403, 404, 403],
  "PUT section locks": [200, 403, 403, 404, 403],
};

const TABLE = Object.entries(EXPECTED).flatMap(([route, statuses]) =>
  ACTORS.map((actor, index) => ({ route, actor, status: statuses[index] })),
);

describe("DF-73 role-by-route table", () => {
  it.each(TABLE)("$route as $actor answers $status", async ({ route, actor, status }) => {
    const response = await ROUTES[route](cookieOf(actor), sectionOf(actor));
    if (response.headers.get("content-type")?.includes("text/event-stream")) await response.text();
    expect(response.status).toBe(status);
  });
});

// --- what the table's answers carry -----------------------------------------------------------------------------

describe("what an invited author is told", () => {
  it("refuses answers to an invited author with 403 owner_only, not a 404", async () => {
    const res = await ROUTES["PUT answers"](roster.cookie(roster.sam), "methods");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatchObject({
      code: "owner_only",
      message: expect.stringContaining("whole document"),
    });
  });

  it("sets a decision for a locked section aside and applies the rest", async () => {
    const res = await postDecisions(
      request(`/api/documents/${docId}/decisions`, "POST", roster.cookie(roster.sam), {
        answers: [
          { sectionId: "methods", option: "write_myself" },
          { sectionId: "results", option: "write_myself" },
        ],
      }),
      at(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied.map((item: { sectionId: string }) => item.sectionId)).toEqual(["methods"]);
    expect(body.unread).toEqual([expect.objectContaining({ sectionId: "results", reason: "section_locked" })]);
  });

  it("refuses a reply none of whose decisions the invited author may change", async () => {
    const before = await auditOf();
    const res = await ROUTES["POST decisions"](roster.cookie(roster.sam), "results");
    const body = await res.json();
    expect([res.status, body.error.code]).toEqual([403, "sections_not_editable"]);
    expect(body.error.details.unread).toEqual([
      expect.objectContaining({ sectionId: "results", reason: "section_locked" }),
    ]);
    expect(await auditOf()).toEqual(before);
  });

  it("names the requested sections an invited author may not change in a skipped event", async () => {
    const res = await generate(
      request(`/api/documents/${docId}/generate`, "POST", roster.cookie(roster.sam), {
        sectionIds: ["methods", "results", "background"],
      }),
      at(),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain(
      `event: skipped\ndata: ${JSON.stringify({ sectionIds: ["results", "background"], reason: "not_editable" })}`,
    );
    expect(text.indexOf("event: skipped")).toBeLessThan(text.indexOf("event: unit-start"));
    expect(text).toContain("event: done");
  });

  it("refuses generation with 403 sections_not_editable when no requested section is the invited author's", async () => {
    const res = await ROUTES["POST generate"](roster.cookie(roster.sam), "results");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "sections_not_editable", sectionIds: ["results"] });
  });

  it("says why a locked section is refused on the unit routes", async () => {
    const res = await ROUTES["POST unit action"](roster.cookie(roster.sam), "results");
    expect(await res.json()).toEqual({
      error: "This section is locked by the document's author.",
      code: "section_locked",
    });
  });

  it("writes the download line for an invited author's export and download", async () => {
    expect((await ROUTES["GET export"](roster.cookie(roster.sam), "methods")).status).toBe(200);
    expect((await ROUTES["POST download"](roster.cookie(roster.sam), "methods")).status).toBe(200);
    const lines = (await auditOf()).filter((entry) => entry.action.startsWith("Downloaded"));
    expect(lines.map((entry) => entry.who)).toEqual(["Sam Nguyen", "Sam Nguyen"]);
  });
});

describe("the document's author on a section route", () => {
  it("is let in without reading the sharing file", async () => {
    const reads = vi.spyOn(deps.objects, "readText");
    expect((await ROUTES["POST unit action"](roster.cookie(roster.sarah), "results")).status).toBe(200);
    expect(reads.mock.calls.map(([key]) => key).filter((key) => key.endsWith("/sharing.json"))).toEqual([]);
  });
});

describe("the correction event's actor", () => {
  it("is the signed-in user, whatever the body claims", async () => {
    const res = await unitAction(
      request(`${unitPath("methods")}/action`, "POST", roster.cookie(roster.sam), {
        type: "FLAG",
        actor: "someone.else@example.com",
      }),
      unitAt("methods"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).event.actor).toBe(roster.sam.email);
    expect(store.events.at(-1)?.actor).toBe(roster.sam.email);
  });
});

// --- concurrent sharing writes and their audit ------------------------------------------------------------------

describe("sharing writes", () => {
  it("keeps a lock change that races an invite", async () => {
    const sarah = roster.cookie(roster.sarah);
    const [invited, locked] = await Promise.all([
      share(sarah, { email: riley.email }),
      lock(sarah, ["results", "background"]),
    ]);
    expect([invited.status, locked.status]).toEqual([200, 200]);
    const after = await sharingOf();
    expect(after.locked_section_ids).toEqual(["results", "background"]);
    expect(after.collaborators.map((item: { email: string }) => item.email).sort()).toEqual([
      riley.email,
      roster.sam.email,
    ]);
  });

  it("keeps an invite that races a removal", async () => {
    const sarah = roster.cookie(roster.sarah);
    await Promise.all([
      share(sarah, { email: riley.email }),
      removeAuthor(
        request(`/api/documents/${docId}/collaborators/${encodeURIComponent(roster.sam.email)}`, "DELETE", sarah),
        withParams({ id: docId, email: roster.sam.email }),
      ),
    ]);
    expect((await sharingOf()).collaborators.map((item: { email: string }) => item.email)).toEqual([riley.email]);
  });

  it("puts invite, removal, lock and unlock on the document's audit trail, by name and section id", async () => {
    const sarah = roster.cookie(roster.sarah);
    await lock(sarah, ["background"]);
    await removeAuthor(
      request(`/api/documents/${docId}/collaborators/${encodeURIComponent(roster.sam.email)}`, "DELETE", sarah),
      withParams({ id: docId, email: roster.sam.email }),
    );
    const trail = (await auditOf())
      .filter((entry) => entry.at !== "Created")
      .map((entry) => [entry.at, entry.who, entry.action]);
    expect(trail).toEqual([
      ["Invited", "Sarah Chen", "Invited Sam Nguyen to author sections: methods, results"],
      ["Locked", "Sarah Chen", "Locked sections: results"],
      ["Locked", "Sarah Chen", "Locked sections: background"],
      ["Unlocked", "Sarah Chen", "Unlocked sections: results"],
      ["Removed", "Sarah Chen", "Removed Sam Nguyen as an author"],
    ]);
    expect(JSON.stringify(trail)).not.toContain("@");
  });
});

describe("DELETE /collaborators/{email}", () => {
  const remove = (email: string, body?: unknown) =>
    removeAuthor(
      request(
        `/api/documents/${docId}/collaborators/${encodeURIComponent(email)}`,
        "DELETE",
        roster.cookie(roster.sarah),
        body,
      ),
      withParams({ id: docId, email }),
    );

  it("decodes the email once: a decoded path segment is used as it is", async () => {
    // Next hands the handler the decoded segment; a second decode would turn %25 into % or throw.
    expect((await remove("sam.nguyen@example.com")).status).toBe(200);
    const twice = await removeAuthor(
      request(`/api/documents/${docId}/collaborators/x`, "DELETE", roster.cookie(roster.sarah)),
      withParams({ id: docId, email: "50%off@example.com" }),
    );
    expect([twice.status, (await twice.json()).error.code]).toEqual([404, "not_a_collaborator"]);
  });

  it("still accepts a segment that arrives encoded", async () => {
    expect((await remove(encodeURIComponent(roster.sam.email))).status).toBe(200);
  });

  it("takes the email from the body when one is sent", async () => {
    const res = await removeAuthor(
      request(`/api/documents/${docId}/collaborators/-`, "DELETE", roster.cookie(roster.sarah), {
        email: roster.sam.email,
      }),
      withParams({ id: docId, email: "-" }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).collaborators).toEqual([]);
  });
});
