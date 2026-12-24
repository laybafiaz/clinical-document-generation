import { beforeAll, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, type Deps } from "@/server/deps";
import { gate, isPublicPath } from "@/server/auth/gate";
import { createSession } from "@/server/auth/session";
import type { User } from "@/server/users/store";
import { iapTestConfig, testConfig } from "../support/env";
import { testIapKeys, type TestIapKeys } from "../support/jwt";

const AUD = "/projects/123456789012/global/backendServices/67401";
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
const req = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://docgen.example.com${path}`, { headers });

describe("public paths", () => {
  it("serves login, signed-out, static assets and the auth routes without a session", () => {
    for (const path of [
      "/login",
      "/login/ping",
      "/signed-out",
      "/_next/static/x.js",
      "/logo.svg",
      "/api/auth/login",
      "/api/auth/me",
      "/api/health",
    ]) {
      expect(isPublicPath(path), path).toBe(true);
    }
    for (const path of ["/", "/skills", "/api/skills", "/api/users", "/docs/api", "/bff/api/skills"])
      expect(isPublicPath(path), path).toBe(false);
  });
});

describe("gate in dev mode", () => {
  let deps: Deps;
  beforeAll(async () => {
    deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(oscar, "seed");
  });
  it("sends anonymous page requests to /login and answers anonymous API requests with 401", async () => {
    expect(await gate(deps, req("/skills"))).toEqual({
      kind: "redirect",
      location: "https://docgen.example.com/login",
      setCookie: undefined,
    });
    expect(await gate(deps, req("/api/skills"))).toEqual({
      kind: "json",
      status: 401,
      body: { error: { code: "not_authenticated", message: "Not signed in." } },
      setCookie: undefined,
    });
  });
  it("lets a valid session through and clears a dead one", async () => {
    const { token } = createSession(deps.config, oscar);
    expect(await gate(deps, req("/skills", { cookie: `docforge_session=${token}` }))).toEqual({ kind: "next" });
    const dead = await gate(deps, req("/skills", { cookie: "docforge_session=a.b" }));
    expect(dead).toMatchObject({
      kind: "redirect",
      location: "https://docgen.example.com/login?error=session_expired",
    });
    expect((dead as { setCookie?: string }).setCookie).toBe("docforge_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    expect(await gate(deps, req("/login"))).toEqual({ kind: "next" });
  });
});

describe("gate in iap mode", () => {
  it("refuses everything but public paths without the front door's assertion", async () => {
    const deps = makeDeps(iapTestConfig(), new MemoryDatabase(), { iapKeys: iap.keys });
    expect(await gate(deps, req("/skills"))).toMatchObject({
      kind: "redirect",
      location: "https://docgen.example.com/login",
    });
    expect(await gate(deps, req("/api/skills"))).toMatchObject({ kind: "json", status: 401 });
    expect(await gate(deps, req("/bff/api/skills"))).toMatchObject({
      kind: "redirect",
      location: "https://docgen.example.com/login",
    });
  });
  it("signs a known IAP identity in automatically on a page load and sends unknown ones to the role-pending message", async () => {
    const deps = makeDeps(iapTestConfig(), new MemoryDatabase(), { iapKeys: iap.keys });
    await deps.users.append(oscar, "seed");
    const own = await iap.sign({ aud: AUD, email: oscar.email });
    const first = await gate(deps, req("/", { "x-goog-iap-jwt-assertion": own }));
    expect(first).toMatchObject({ kind: "redirect", location: "https://docgen.example.com/" });
    expect((first as { setCookie?: string }).setCookie).toMatch(
      /^docforge_session=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; .*; Secure$/,
    );
    const unknown = await iap.sign({ aud: AUD, email: "new.person@example.com" });
    expect(await gate(deps, req("/skills", { "x-goog-iap-jwt-assertion": unknown }))).toMatchObject({
      kind: "redirect",
      location: "https://docgen.example.com/login?error=role_pending",
    });
    // A failed exchange must not loop: /login?error=... is never bootstrapped again.
    expect(await gate(deps, req("/login?error=role_pending", { "x-goog-iap-jwt-assertion": unknown }))).toEqual({
      kind: "next",
    });
    // API requests are never bootstrapped; they are answered by handle().
    expect(await gate(deps, req("/api/skills", { "x-goog-iap-jwt-assertion": own }))).toMatchObject({
      kind: "json",
      status: 401,
    });
  });
  it("does not sign anyone in automatically while demo personas are offered", async () => {
    const deps = makeDeps(iapTestConfig({ iapDemoLogin: true }), new MemoryDatabase(), { iapKeys: iap.keys });
    await deps.users.append(oscar, "seed");
    const own = await iap.sign({ aud: AUD, email: oscar.email });
    expect(await gate(deps, req("/", { "x-goog-iap-jwt-assertion": own }))).toMatchObject({
      kind: "redirect",
      location: "https://docgen.example.com/login",
    });
    const { token } = createSession(deps.config, oscar);
    expect(await gate(deps, req("/", { "x-goog-iap-jwt-assertion": own, cookie: `docforge_session=${token}` }))).toEqual({
      kind: "next",
    });
  });
});

describe("Knowledge pre-render boundaries", () => {
  it("refuses Benchmarks to a business administrator before streaming", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    await deps.users.append(oscar, "seed");
    const cookie = `docforge_session=${createSession(deps.config, oscar).token}`;
    expect(await gate(deps, req("/knowledge/quality/benchmarks", { cookie }))).toMatchObject({
      kind: "json",
      status: 403,
    });
  });
  it("keeps image-like names under protected source assets private", () => {
    expect(isPublicPath("/api/knowledge/assets/figures/synthetic-a/image.png")).toBe(false);
  });
});
