import { beforeAll, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, type Deps } from "@/server/deps";
import { principalFromRequest } from "@/server/auth/principal";
import { createSession } from "@/server/auth/session";
import type { User } from "@/server/users/store";
import { iapTestConfig, testConfig } from "../support/env";
import { testIapKeys, type TestIapKeys } from "../support/jwt";

const AUD = "/projects/123456789012/global/backendServices/67401";
const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
const oscar: User = { email: "oscar.kennis@example.com", name: "Oscar Kennis", persona: "business-admin", role: "Business Administrator", initials: "OK", status: "active", sub: "" };
let iap: TestIapKeys;
beforeAll(async () => {
  iap = await testIapKeys();
});

function request(deps: Deps, token: string | null, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:3001/api/skills", {
    headers: { ...(token ? { cookie: `${deps.config.sessionCookieName}=${token}` } : {}), ...headers },
  });
}

describe("principalFromRequest (dev mode)", () => {
  it("identifies the signed-in user from the cookie", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(maya, "seed");
    const { token } = createSession(deps.config, maya);
    const result = await principalFromRequest(deps, request(deps, token));
    expect(result.ok && result.principal.user.email).toBe("maya.patel@example.com");
  });
  it("refuses missing, tampered and expired cookies, clearing the dead ones", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(maya, "seed");
    expect(await principalFromRequest(deps, request(deps, null))).toMatchObject({ ok: false, status: 401, code: "not_authenticated", clearCookie: false });
    const { token } = createSession(deps.config, maya);
    expect(await principalFromRequest(deps, request(deps, `${token.slice(0, -3)}xyz`))).toMatchObject({ ok: false, status: 401, code: "session_expired", clearCookie: true });
    const stale = makeDeps(testConfig(), deps.db, { now: () => new Date(Date.now() + 9 * 3600 * 1000) });
    expect(await principalFromRequest(stale, request(deps, token))).toMatchObject({ ok: false, code: "session_expired", clearCookie: true });
  });
  it("re-reads the account on every request: deactivated or deleted accounts are refused", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(maya, "seed");
    const { token } = createSession(deps.config, maya);
    await deps.users.append({ ...maya, status: "inactive" }, "alex.rivera@example.com");
    expect(await principalFromRequest(deps, request(deps, token))).toMatchObject({ ok: false, status: 403, code: "account_inactive", clearCookie: false });
    const ghost = createSession(deps.config, { email: "ghost@example.com", persona: "administrator" });
    expect(await principalFromRequest(deps, request(deps, ghost.token))).toMatchObject({ ok: false, status: 401, code: "not_authenticated" });
  });
});

describe("principalFromRequest (iap mode)", () => {
  it("requires the front-door assertion to match the session, except for demo personas when demo login is on", async () => {
    const deps = makeDeps(iapTestConfig(), new MemoryDatabase(), { iapKeys: iap.keys });
    await deps.users.append(oscar, "seed");
    await deps.users.append(maya, "seed");
    const { token } = createSession(deps.config, oscar);
    const own = await iap.sign({ aud: AUD, email: "OSCAR.KENNIS@example.com" });
    expect((await principalFromRequest(deps, request(deps, token, { "x-goog-iap-jwt-assertion": own }))).ok).toBe(true);
    const other = await iap.sign({ aud: AUD, email: maya.email });
    expect(await principalFromRequest(deps, request(deps, token, { "x-goog-iap-jwt-assertion": other }))).toMatchObject({ ok: false, status: 401, code: "not_authenticated", clearCookie: true });
    expect(await principalFromRequest(deps, request(deps, token))).toMatchObject({ ok: false, status: 401, code: "iap_unavailable", clearCookie: true });
    const demoSession = createSession(deps.config, maya);
    expect(await principalFromRequest(deps, request(deps, demoSession.token, { "x-goog-iap-jwt-assertion": own }))).toMatchObject({ ok: false, code: "not_authenticated" });
    const withDemo = makeDeps(iapTestConfig({ iapDemoLogin: true }), deps.db, { iapKeys: iap.keys });
    expect((await principalFromRequest(withDemo, request(deps, demoSession.token, { "x-goog-iap-jwt-assertion": own }))).ok).toBe(true);
  });
});
