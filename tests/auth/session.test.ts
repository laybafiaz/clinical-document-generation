import { describe, expect, it } from "vitest";
import { createSession, expiresAt, readCookie, sessionCookie, verifySession } from "@/server/auth/session";
import { iapTestConfig, testConfig } from "../support/env";

const user = { email: " Maya.Patel@example.com ", persona: "skills-creator" };

describe("signed sessions", () => {
  it("round-trips a session with a normalised e-mail, a csrf value and the configured lifetime", () => {
    const config = testConfig({ sessionTtlSeconds: 3600 });
    const { token, session } = createSession(config, user, 1_000_000);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(session).toMatchObject({ email: "maya.patel@example.com", persona: "skills-creator", iat: 1_000_000, exp: 1_003_600 });
    expect(session.csrf).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(verifySession(config, token, 1_000_001)).toEqual(session);
    expect(expiresAt(session)).toBe("1970-01-12T14:46:40.000Z");
  });
  it("rejects tampered, expired, foreign-secret and malformed tokens", () => {
    const config = testConfig({ sessionTtlSeconds: 3600 });
    const { token } = createSession(config, user, 1_000_000);
    expect(verifySession(config, token, 1_003_600)).toBeNull();
    expect(verifySession(config, `${token.slice(0, -4)}AAAA`, 1_000_001)).toBeNull();
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), persona: "administrator" })).toString("base64url");
    expect(verifySession(config, `${forged}.${signature}`, 1_000_001)).toBeNull();
    expect(verifySession({ ...config, sessionSecret: "u".repeat(40) }, token, 1_000_001)).toBeNull();
    expect(verifySession(config, "", 1)).toBeNull();
    expect(verifySession(config, "a.b.c", 1)).toBeNull();
    expect(verifySession(config, "not base64!.sig", 1)).toBeNull();
    expect(verifySession(config, "x".repeat(3000), 1)).toBeNull();
  });
  it("refuses a token whose lifetime exceeds the current configuration", () => {
    const long = testConfig({ sessionTtlSeconds: 86400 });
    const { token } = createSession(long, user, 1_000_000);
    expect(verifySession(testConfig({ sessionTtlSeconds: 3600 }), token, 1_000_001)).toBeNull();
  });
  it("reads the cookie from a request and writes it with the right attributes", () => {
    const config = testConfig();
    const request = new Request("http://localhost:3001/api/auth/me", { headers: { cookie: "other=1; docforge_session=abc.def; x=y" } });
    expect(readCookie(request, "docforge_session")).toBe("abc.def");
    expect(readCookie(request, "missing")).toBeNull();
    expect(sessionCookie(config, "abc.def")).toBe("docforge_session=abc.def; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800");
    expect(sessionCookie(config, null)).toBe("docforge_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    expect(sessionCookie(iapTestConfig(), "t")).toContain("; Secure");
  });
});
