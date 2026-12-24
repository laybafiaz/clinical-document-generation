import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { createSession } from "@/server/auth/session";
import type { User } from "@/server/users/store";
import { GET as listUsers, POST as createUser } from "../../src/app/api/users/route";
import { PATCH as updateUser } from "../../src/app/api/users/[email]/route";
import { testConfig } from "../support/env";

const ORIGIN = "http://localhost:3001";
const admin: User = { email: "alex.rivera@example.com", name: "Alex Rivera", persona: "administrator", role: "System Administrator", initials: "AR", status: "active", sub: "" };
const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
const sam: User = { email: "sam.nguyen@example.com", name: "Sam Nguyen", persona: "document-creator", role: "Document Author", initials: "SN", status: "inactive", sub: "" };
const pending: User = { email: "first.last@example.com", name: "First Last", persona: "", role: "No role yet", initials: "FL", status: "pending", sub: "" };
let deps: Deps;
let db: MemoryDatabase;
let asAdmin: string;
let asMaya: string;

beforeEach(async () => {
  db = new MemoryDatabase();
  deps = makeDeps(testConfig(), db);
  for (const user of [admin, maya, sam, pending]) await deps.users.append(user, "seed");
  asAdmin = `docforge_session=${createSession(deps.config, admin).token}`;
  asMaya = `docforge_session=${createSession(deps.config, maya).token}`;
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const req = (path: string, method: string, cookie: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const patch = (email: string, cookie: string, body: unknown) => updateUser(req(`/api/users/${encodeURIComponent(email)}`, "PATCH", cookie, body), { params: Promise.resolve({ email: encodeURIComponent(email) }) });

describe("GET /api/users", () => {
  it("lets a skills creator search active and pending accounts for testers, excluding inactive ones", async () => {
    const all = await listUsers(req("/api/users", "GET", asMaya));
    expect(all.status).toBe(200);
    expect((await all.json()).map((u: { email: string }) => u.email).sort()).toEqual(["alex.rivera@example.com", "first.last@example.com", "maya.patel@example.com"]);
    const some = await listUsers(req("/api/users?q=alex", "GET", asMaya));
    expect(await some.json()).toEqual([{ email: "alex.rivera@example.com", name: "Alex Rivera", role: "System Administrator", skill_count: 0, doc_count: 0, is_online: false, status: "active", persona: "administrator" }]);
  });
  it("refuses personas without skill.create or user.manage", async () => {
    const jordan: User = { email: "jordan.lee@example.com", name: "Jordan Lee", persona: "business-admin", role: "Business Administrator", initials: "JL", status: "active", sub: "" };
    await deps.users.append(jordan, "seed");
    expect((await listUsers(req("/api/users", "GET", `docforge_session=${createSession(deps.config, jordan).token}`))).status).toBe(403);
  });
});

describe("POST /api/users", () => {
  it("lets the administrator add an account and refuses duplicates and unknown personas", async () => {
    const created = await createUser(req("/api/users", "POST", asAdmin, { email: " New.Person@example.com ", name: "New Person", persona: "skill-creator" }));
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ email: "new.person@example.com", persona: "skills-creator", role: "Skills Creator", status: "active" });
    const duplicate = await createUser(req("/api/users", "POST", asAdmin, { email: "maya.patel@example.com", name: "Maya", persona: "administrator" }));
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error.code).toBe("user_exists");
    expect((await createUser(req("/api/users", "POST", asAdmin, { email: "x@example.com", name: "X", persona: "ceo" }))).status).toBe(422);
    expect((await createUser(req("/api/users", "POST", asMaya, { email: "y@example.com", name: "Y", persona: "administrator" }))).status).toBe(403);
  });
});

describe("PATCH /api/users/{email}", () => {
  it("assigns a role to a pending user (activating them) and notifies them; changes an existing role", async () => {
    const assigned = await patch("first.last@example.com", asAdmin, { persona: "skills-creator" });
    expect(assigned.status).toBe(200);
    expect(await assigned.json()).toMatchObject({ persona: "skills-creator", role: "Skills Creator", status: "active" });
    const changed = await patch("maya.patel@example.com", asAdmin, { persona: "business-admin" });
    expect(await changed.json()).toMatchObject({ persona: "business-admin" });
    const notices = db.rows.get("notifications_versions") ?? [];
    expect(notices.map((n) => [n.recipient_email, n.title])).toEqual([
      ["first.last@example.com", "Role assigned"],
      ["maya.patel@example.com", "Role changed"],
    ]);
    expect(notices[0].body).toBe("Alex Rivera gave you the Skills Creator role. Welcome to DocGen.");
  });
  it("changes status, and refuses the unsafe changes with stable codes", async () => {
    expect(await (await patch("maya.patel@example.com", asAdmin, { status: "inactive" })).json()).toMatchObject({ status: "inactive" });
    expect(await (await patch("sam.nguyen@example.com", asAdmin, { status: "active" })).json()).toMatchObject({ status: "active" });
    const selfRole = await patch("alex.rivera@example.com", asAdmin, { persona: "skills-creator" });
    expect([selfRole.status, (await selfRole.json()).error.code]).toEqual([409, "self_role_change"]);
    const selfOff = await patch("alex.rivera@example.com", asAdmin, { status: "inactive" });
    expect([selfOff.status, (await selfOff.json()).error.code]).toEqual([409, "self_deactivate"]);
    const roleless = await patch("first.last@example.com", asAdmin, { status: "active" });
    expect([roleless.status, (await roleless.json()).error.code]).toEqual([409, "role_required"]);
    const missing = await patch("ghost@example.com", asAdmin, { persona: "administrator" });
    expect([missing.status, (await missing.json()).error.code]).toEqual([404, "user_not_found"]);
    expect((await patch("maya.patel@example.com", asAdmin, { persona: "administrator", status: "active" })).status).toBe(422);
    expect((await patch("maya.patel@example.com", asAdmin, {})).status).toBe(422);
    expect((await patch("maya.patel@example.com", asMaya, { persona: "administrator" })).status).toBe(403);
  });
  it("treats an e-mail segment that cannot be decoded as an unknown account", async () => {
    const response = await updateUser(req("/api/users/%E0%A4%A", "PATCH", asAdmin, { status: "inactive" }), { params: Promise.resolve({ email: "%E0%A4%A" }) });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("user_not_found");
  });
});
