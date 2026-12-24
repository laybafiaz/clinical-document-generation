import { beforeAll, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, type Deps } from "@/server/deps";
import { ensureDemoRoster, loginResponse, signInWithIap, signInWithPassword } from "@/server/auth/login";
import { verifySession } from "@/server/auth/session";
import { UsersStore, type User } from "@/server/users/store";
import { iapTestConfig, testConfig } from "../support/env";
import { testIapKeys, type TestIapKeys } from "../support/jwt";

const AUD = "/projects/123456789012/global/backendServices/67401";
const maya: User = {
  email: "maya.patel@example.com",
  name: "Maya Patel",
  persona: "skills-creator",
  role: "Skills Creator",
  initials: "MP",
  status: "active",
  sub: "",
};
const admin: User = {
  email: "alex.rivera@example.com",
  name: "Alex Rivera",
  persona: "administrator",
  role: "System Administrator",
  initials: "AR",
  status: "active",
  sub: "",
};
const oscar: User = {
  email: "oscar.kennis@example.com",
  name: "Oscar Kennis",
  persona: "business-admin",
  role: "Business Administrator",
  initials: "OK",
  status: "active",
  sub: "",
};
let iap: TestIapKeys;
beforeAll(async () => {
  iap = await testIapKeys();
});

async function iapDeps(users: User[] = [maya, admin, oscar]): Promise<Deps> {
  const deps = makeDeps(iapTestConfig(), new MemoryDatabase(), { iapKeys: iap.keys });
  for (const user of users) await deps.users.append(user, "seed");
  return deps;
}

describe("sign-in with the IAP assertion", () => {
  it("opens a session for a known, active account whatever the e-mail casing", async () => {
    const deps = await iapDeps();
    const result = await signInWithIap(deps, await iap.sign({ aud: AUD, email: " Oscar.Kennis@example.com " }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.user.email).toBe("oscar.kennis@example.com");
      expect(verifySession(deps.config, result.token)?.persona).toBe("business-admin");
      expect(loginResponse(result.user, result.session)).toMatchObject({
        user: {
          email: "oscar.kennis@example.com",
          name: "Oscar Kennis",
          persona: "business-admin",
          role: "Business Administrator",
          initials: "OK",
        },
        allowed_pages: [
          "home",
          "documents",
          "document",
          "skills",
          "skill",
          "knowledge",
          "knowledge-review",
          "knowledge-standards",
          "playground",
        ],
        allowed_actions: ["skill.publish"],
        default_page: "home",
        csrf: result.session.csrf,
      });
    }
  });
  it("records an unknown corporate identity as pending, tells the administrators, opens no session, and does not duplicate on retry", async () => {
    const deps = await iapDeps();
    const db = deps.db as MemoryDatabase;
    const token = await iap.sign({ aud: AUD, email: "first.last@example.com" });
    expect(await signInWithIap(deps, token)).toEqual({ ok: false, code: "role_pending" });
    expect(await signInWithIap(deps, token)).toEqual({ ok: false, code: "role_pending" });
    const pending = await deps.users.get("first.last@example.com");
    expect(pending).toMatchObject({ status: "pending", persona: "", role: "No role yet", name: "First Last" });
    expect(db.rows.get("users_versions")?.filter((r) => r.email === "first.last@example.com")).toHaveLength(1);
    const notices = db.rows.get("notifications_versions") ?? [];
    expect(notices.map((n) => n.recipient_email)).toEqual(["alex.rivera@example.com"]);
  });
  it("refuses inactive and role-less accounts, bad tokens, and any use outside iap mode", async () => {
    const deps = await iapDeps([
      { ...maya, status: "inactive" },
      { ...oscar, persona: "", role: "No role yet" },
    ]);
    expect(await signInWithIap(deps, await iap.sign({ aud: AUD, email: maya.email }))).toEqual({
      ok: false,
      code: "account_inactive",
    });
    expect(await signInWithIap(deps, await iap.sign({ aud: AUD, email: oscar.email }))).toEqual({
      ok: false,
      code: "role_pending",
    });
    expect(await signInWithIap(deps, "garbage")).toEqual({ ok: false, code: "invalid_token" });
    expect(await signInWithIap(deps, null)).toEqual({ ok: false, code: "iap_unavailable" });
    expect(await signInWithIap(makeDeps({ ...deps.config, iapAudience: "" }, new MemoryDatabase()), "x")).toEqual({
      ok: false,
      code: "sso_not_configured",
    });
    const dev = makeDeps(testConfig(), new MemoryDatabase());
    expect(await signInWithIap(dev, await iap.sign({ aud: AUD, email: maya.email }))).toEqual({
      ok: false,
      code: "iap_disabled",
    });
  });
});

describe("sign-in with the demo password", () => {
  it("signs a stored account in during dev mode, ignoring case and spaces, and seeds the roster once", async () => {
    const db = new MemoryDatabase();
    const deps = makeDeps(testConfig(), db);
    const result = await signInWithPassword(deps, " MAYA.PATEL@example.com ", "demo");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user.persona).toBe("skills-creator");
    expect((await deps.users.list()).map((u) => u.email).sort()).toEqual([
      "alex.rivera@example.com",
      "jordan.lee@example.com",
      "maya.patel@example.com",
      "sam.nguyen@example.com",
      "sarah.chen@example.com",
    ]);
    await ensureDemoRoster(deps);
    expect(db.rows.get("users_versions")).toHaveLength(5);
  });
  it("never overwrites a role an administrator assigned to a demo account", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(
      { ...maya, persona: "business-admin", role: "Business Administrator" },
      "alex.rivera@example.com",
    );
    const result = await signInWithPassword(deps, maya.email, "demo");
    expect(result.ok && result.user.persona).toBe("business-admin");
  });
  it("rejects unknown accounts, wrong passwords and inactive demo accounts", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    expect(await signInWithPassword(deps, "nobody@example.com", "demo")).toEqual({
      ok: false,
      code: "invalid_credentials",
    });
    expect(await signInWithPassword(deps, maya.email, "Demo")).toEqual({ ok: false, code: "invalid_credentials" });
    expect(await signInWithPassword(deps, "sam.nguyen@example.com", "demo")).toEqual({
      ok: false,
      code: "account_inactive",
    });
  });
  it("re-reads the roster before seeding so a stale cache can't miss an account written by another instance", async () => {
    const db = new MemoryDatabase();
    const deps = makeDeps(testConfig(), db);
    await deps.users.list(); // primes deps.users' cache while the roster is still empty
    const other = new UsersStore(db);
    await other.append(
      { ...maya, persona: "business-admin", role: "Business Administrator" },
      "alex.rivera@example.com",
    );
    await ensureDemoRoster(deps);
    expect(db.rows.get("users_versions")?.filter((r) => r.email === maya.email)).toHaveLength(1); // no duplicate seed row for maya
    expect((await deps.users.get(maya.email))?.persona).toBe("business-admin"); // the admin-assigned persona survives seeding
  });
  it("is off in iap mode unless demo login is on, and then only opens the demo roster", async () => {
    const off = await iapDeps();
    expect(await signInWithPassword(off, maya.email, "demo")).toEqual({ ok: false, code: "password_login_disabled" });
    const on = makeDeps(iapTestConfig({ iapDemoLogin: true }), new MemoryDatabase(), { iapKeys: iap.keys });
    await on.users.append(oscar, "seed");
    expect(await signInWithPassword(on, oscar.email, "demo")).toEqual({ ok: false, code: "invalid_credentials" });
    expect((await signInWithPassword(on, "jordan.lee@example.com", "demo")).ok).toBe(true);
  });
});
