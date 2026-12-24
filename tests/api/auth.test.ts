import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { createSession } from "@/server/auth/session";
import type { User } from "@/server/users/store";
import { GET as health } from "../../src/app/api/health/route";
import { GET as authConfig } from "../../src/app/api/auth/config/route";
import { POST as login } from "../../src/app/api/auth/login/route";
import { POST as iapLogin } from "../../src/app/api/auth/iap/route";
import { POST as logout } from "../../src/app/api/auth/logout/route";
import { GET as me } from "../../src/app/api/auth/me/route";
import { iapTestConfig, testConfig } from "../support/env";
import { testIapKeys, type TestIapKeys } from "../support/jwt";

const AUD = "/projects/123456789012/global/backendServices/67401";
const ORIGIN = "http://localhost:3001";
const oscar: User = { email: "oscar.kennis@example.com", name: "Oscar Kennis", persona: "business-admin", role: "Business Administrator", initials: "OK", status: "active", sub: "" };
let iap: TestIapKeys;
let deps: Deps;
beforeAll(async () => {
  iap = await testIapKeys();
});
beforeEach(() => {
  deps = makeDeps(testConfig(), new MemoryDatabase());
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { origin: ORIGIN, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const get = (path: string, headers: Record<string, string> = {}) => new Request(`${ORIGIN}${path}`, { headers });
const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

describe("health and auth config", () => {
  it("answers health without a session", async () => {
    const response = await health(get("/api/health"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
  it("describes the sign-in mode", async () => {
    expect(await (await authConfig(get("/api/auth/config"))).json()).toMatchObject({ mode: "dev", login_url: "/api/auth/login", logout_url: "/api/auth/logout", password_login: true, ai_mode: "demo" });
    setDeps(makeDeps(iapTestConfig(), deps.db));
    expect(await (await authConfig(get("/api/auth/config"))).json()).toMatchObject({ mode: "iap", password_login: false });
  });
});

describe("password login, me and logout", () => {
  it("signs a demo persona in, sets the cookie, then serves /me and clears on logout", async () => {
    const response = await login(post("/api/auth/login", { email: " Maya.Patel@example.com ", password: "demo" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ user: { email: "maya.patel@example.com", persona: "skills-creator" }, default_page: "home", allowed_actions: ["skill.create", "skill.edit", "skill.eval"] });
    expect(body.csrf).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(response.headers.get("set-cookie")).toMatch(/^docforge_session=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800$/);
    const cookie = cookieOf(response);
    const who = await me(get("/api/auth/me", { cookie }));
    expect(who.status).toBe(200);
    expect((await who.json()).user.email).toBe("maya.patel@example.com");
    const out = await logout(post("/api/auth/logout", undefined, { cookie }));
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toBe("docforge_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    expect(out.headers.get("clear-site-data")).toBe('"cache"');
    expect((await me(get("/api/auth/me"))).status).toBe(401);
  });
  it("refuses wrong credentials with the envelope and without a cookie", async () => {
    const response = await login(post("/api/auth/login", { email: "maya.patel@example.com", password: "nope" }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: "invalid_credentials", message: "Invalid email or password." } });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect((await login(post("/api/auth/login", { email: "x" }))).status).toBe(422);
    expect((await login(new Request(`${ORIGIN}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))).status).toBe(403);
  });
});

describe("IAP exchange", () => {
  it("is refused in dev mode and opens a session in iap mode", async () => {
    const dev = await iapLogin(post("/api/auth/iap", undefined, { "x-goog-iap-jwt-assertion": "x" }));
    expect(dev.status).toBe(403);
    expect((await dev.json()).error.code).toBe("iap_disabled");
    const iapDeps = makeDeps(iapTestConfig(), new MemoryDatabase(), { iapKeys: iap.keys });
    await iapDeps.users.append(oscar, "seed");
    setDeps(iapDeps);
    const assertion = await iap.sign({ aud: AUD, email: oscar.email });
    const response = await iapLogin(post("/api/auth/iap", undefined, { origin: "https://docgen.example.com", host: "docgen.example.com", "x-forwarded-proto": "https", "x-goog-iap-jwt-assertion": assertion }));
    expect(response.status).toBe(200);
    expect((await response.json()).user.email).toBe("oscar.kennis@example.com");
    expect(response.headers.get("set-cookie")).toContain("; Secure");
    const unknown = await iap.sign({ aud: AUD, email: "new.person@example.com" });
    const pending = await iapLogin(post("/api/auth/iap", undefined, { origin: "https://docgen.example.com", host: "docgen.example.com", "x-forwarded-proto": "https", "x-goog-iap-jwt-assertion": unknown }));
    expect(pending.status).toBe(403);
    expect((await pending.json()).error.code).toBe("role_pending");
    const { token } = createSession(iapDeps.config, oscar);
    const who = await me(get("/api/auth/me", { cookie: `docforge_session=${token}`, "x-goog-iap-jwt-assertion": assertion }));
    expect(who.status).toBe(200);
  });
});
