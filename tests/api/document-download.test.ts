import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import type { DocumentRecord } from "@/server/documents/store";
import { GET as home } from "../../src/app/api/home/route";
import { POST as download } from "../../src/app/api/documents/[id]/download/route";
import { heldLocks, withDocumentLock } from "@/server/locks";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

const saved = (owner: string, version = 0.1): DocumentRecord => ({
  id: "doc-1",
  title: "Dose report",
  kicker: "DocGen",
  type: "Document",
  skill_id: "dose",
  skill_version: "1.0",
  status: "draft",
  version,
  access: "Project team",
  owner,
  updated_label: "Created",
  read_only: false,
  bootstrapped: false,
  audit: [{ at: "Created", at_iso: "2026-10-05T12:00:00.000Z", who: "Sarah Chen", action: "Created" }],
  source_ids: [],
  doc_gs_uri: "",
});

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase(), { now: () => new Date("2026-10-05T18:15:00.000Z") });
  roster = await seedRoster(deps);
  await deps.documents.record(saved(roster.sarah.email), new Date("2026-10-05T12:00:00.000Z"));
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

function deferredHold(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitUntilHeld(key: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (heldLocks().includes(key)) return;
    await Promise.resolve();
  }
  throw new Error(`${key} was never held`);
}

const post = (cookie: string, id = "doc-1") => download(request(`/api/documents/${id}/download`, "POST", cookie, {}), withParams({ id }));

describe("POST /api/documents/:id/download", () => {
  it("records who downloaded the document, when, and the saved version", async () => {
    const response = await post(roster.cookie(roster.sarah));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: "doc-1",
      version: 0.1,
      audit: { who: "Sarah Chen", at_iso: "2026-10-05T18:15:00.000Z", action: "Downloaded v0.1" },
    });

    const trail = await home(request("/api/home", "GET", roster.cookie(roster.jordan)));
    const body = await trail.json();
    expect(body.recent_activity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ who: "Sarah Chen", text: "Downloaded v0.1 · Dose report", at_iso: "2026-10-05T18:15:00.000Z" }),
      ]),
    );
  });

  it("keeps an earlier download and refuses anyone who cannot open the document", async () => {
    expect((await post(roster.cookie(roster.sarah))).status).toBe(200);
    expect((await post(roster.cookie(roster.sarah))).status).toBe(200);
    const rows = await deps.documents.list();
    expect(rows[0]?.audit.map((entry) => entry.action)).toEqual(["Created", "Downloaded v0.1", "Downloaded v0.1"]);

    const stranger = await post(roster.cookie(roster.maya));
    expect([stranger.status, (await stranger.json()).error.code]).toEqual([403, "forbidden"]);
    const otherAuthor = await post(roster.cookie(roster.jordan));
    expect(otherAuthor.status).toBe(200);
    const missing = await post(roster.cookie(roster.sarah), "doc-missing");
    expect(missing.status).toBe(404);
    expect((await post("")).status).toBe(401);
  });

  it("waits for an in-flight download, then records the second on the audit trail", async () => {
    const gate = deferredHold();
    const holding = withDocumentLock("doc-1", () => gate.promise);
    await waitUntilHeld("document:doc-1");
    const pending = post(roster.cookie(roster.sarah));
    gate.resolve();
    await holding;
    expect((await pending).status).toBe(200);
    expect((await deps.documents.list())[0]?.audit.map((entry) => entry.action)).toEqual(["Created", "Downloaded v0.1"]);
  });

  it("records both downloads when two run at the same time", async () => {
    const [first, second] = await Promise.all([post(roster.cookie(roster.sarah)), post(roster.cookie(roster.sarah))]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect((await deps.documents.list())[0]?.audit.filter((entry) => entry.action === "Downloaded v0.1")).toHaveLength(2);
  });
});
