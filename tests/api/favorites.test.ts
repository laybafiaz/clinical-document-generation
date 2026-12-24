// DF-7: a user's favourite skills and documents, kept per user and shown on their landing page.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { GET as listFavorites, PUT as setFavorite } from "../../src/app/api/home/favorites/route";
import { GET as home } from "../../src/app/api/home/route";
import { POST as createDocument } from "../../src/app/api/documents/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore() });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.skills.append(SkillRecord.parse({ id: "csr", name: "CSR", owner: roster.maya.email, status: "published" }), [], { writeKind: "manual_save", createdBy: "" });
  await deps.skills.append(SkillRecord.parse({ id: "draft-one", name: "Draft One", owner: roster.maya.email, status: "draft" }), [], { writeKind: "manual_save", createdBy: "" });
});
afterEach(() => setDeps(undefined));

const star = (cookie: string, body: unknown) => setFavorite(request("/api/home/favorites", "PUT", cookie, body));
const list = async (cookie: string) => (await (await listFavorites(request("/api/home/favorites", "GET", cookie))).json()).favorites;

describe("/api/home/favorites", () => {
  it("stars and unstars a skill, newest first, and the landing page lists them", async () => {
    const maya = roster.cookie(roster.maya);
    expect(await list(maya)).toEqual([]);
    expect((await star(maya, { kind: "skill", id: "csr", favorite: true })).status).toBe(200);
    const after = await (await star(maya, { kind: "skill", id: "draft-one", favorite: true })).json();
    expect(after.favorites).toEqual([
      { kind: "skill", id: "draft-one", title: "Draft One", status: "draft" },
      { kind: "skill", id: "csr", title: "CSR", status: "published" },
    ]);
    // Starring again moves it to the top rather than adding it twice.
    await star(maya, { kind: "skill", id: "csr", favorite: true });
    expect((await list(maya)).map((item: { id: string }) => item.id)).toEqual(["csr", "draft-one"]);
    const landing = await (await home(request("/api/home", "GET", maya))).json();
    expect(landing.favorites.map((item: { id: string }) => item.id)).toEqual(["csr", "draft-one"]);
    await star(maya, { kind: "skill", id: "csr", favorite: false });
    expect((await list(maya)).map((item: { id: string }) => item.id)).toEqual(["draft-one"]);
  });

  it("refuses an item the user cannot open, and keeps each user's favourites apart", async () => {
    const sarah = roster.cookie(roster.sarah);
    const refused = await star(sarah, { kind: "skill", id: "draft-one", favorite: true });
    expect([refused.status, (await refused.json()).error.code]).toEqual([404, "favorite_not_found"]);
    expect((await star(sarah, { kind: "skill", id: "csr", favorite: true })).status).toBe(200);
    expect(await list(roster.cookie(roster.maya))).toEqual([]);
    const bad = await star(sarah, { kind: "folder", id: "x", favorite: true });
    expect(bad.status).toBe(422);
  });

  it("stars a document its author can open, never someone else's, and drops an item that can no longer be opened", async () => {
    const created = await createDocument(request("/api/documents", "POST", roster.cookie(roster.sarah), { skillId: "csr", title: "Dose brief", sourceIds: [], modelId: "mock" }));
    const docId = (await created.json()).doc.id as string;
    const mine = await (await star(roster.cookie(roster.sarah), { kind: "doc", id: docId, favorite: true })).json();
    expect(mine.favorites).toEqual([expect.objectContaining({ kind: "doc", id: docId, title: "Dose brief" })]);
    expect((await star(roster.cookie(roster.sam), { kind: "doc", id: docId, favorite: true })).status).toBe(404);

    await star(roster.cookie(roster.sarah), { kind: "skill", id: "csr", favorite: true });
    const csr = (await deps.skills.get("csr"))!;
    await deps.skills.append({ ...csr, status: "archived" }, [], { writeKind: "status_change", createdBy: "" });
    expect((await list(roster.cookie(roster.sarah))).map((item: { kind: string }) => item.kind)).toEqual(["doc"]);
  });
});
