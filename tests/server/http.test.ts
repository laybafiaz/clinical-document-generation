import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { HttpError } from "@/server/errors";
import { handle, inlineFile, json, MAX_JSON_BODY_BYTES, readForm } from "@/server/http";
import { createSession } from "@/server/auth/session";
import type { User } from "@/server/users/store";
import { testConfig } from "../support/env";

const maya: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };
let deps: Deps;
let cookie: string;

beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase());
  await deps.users.append(maya, "seed");
  cookie = `docforge_session=${createSession(deps.config, maya).token}`;
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

const call = (handler: ReturnType<typeof handle>, init: RequestInit & { url?: string } = {}) =>
  handler(new Request(init.url ?? "http://localhost:3001/api/thing", init), { params: Promise.resolve({ id: "42" }) });
const body = async (response: Response) => (await response.json()) as { error?: { code: string; message: string; details?: unknown } } & Record<string, unknown>;

describe("handle()", () => {
  it("passes the principal and params to the handler and sets the standard headers", async () => {
    const handler = handle({ auth: "required" }, async ({ principal, params }) => json({ who: principal.user.email, id: params.id }));
    const response = await call(handler, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await body(response)).toEqual({ who: "maya.patel@example.com", id: "42" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("echoes a caller's request id", async () => {
    const handler = handle({ auth: "none" }, async ({ requestId }) => json({ requestId }));
    const response = await call(handler, { headers: { "x-request-id": "trace-1" } });
    expect(response.headers.get("x-request-id")).toBe("trace-1");
    expect(await body(response)).toEqual({ requestId: "trace-1" });
  });
  it("refuses unauthenticated and expired sessions with the error envelope, clearing dead cookies", async () => {
    const handler = handle({ auth: "required" }, async () => json({}));
    const anonymous = await call(handler);
    expect(anonymous.status).toBe(401);
    expect(await body(anonymous)).toEqual({ error: { code: "not_authenticated", message: "Not signed in." } });
    expect(anonymous.headers.get("set-cookie")).toBeNull();
    const dead = await call(handler, { headers: { cookie: "docforge_session=abc.def" } });
    expect(dead.status).toBe(401);
    expect((await body(dead)).error?.code).toBe("session_expired");
    expect(dead.headers.get("set-cookie")).toBe("docforge_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  });
  it("lets an optional-auth route see null, and refuses a deactivated account with 403", async () => {
    const optional = handle({ auth: "optional" }, async ({ principal }) => json({ signedIn: principal !== null }));
    expect(await body(await call(optional))).toEqual({ signedIn: false });
    expect(await body(await call(optional, { headers: { cookie } }))).toEqual({ signedIn: true });
    await deps.users.append({ ...maya, status: "inactive" }, "alex.rivera@example.com");
    const required = handle({ auth: "required" }, async () => json({}));
    const response = await call(required, { headers: { cookie } });
    expect(response.status).toBe(403);
    expect((await body(response)).error?.code).toBe("account_inactive");
  });
  it("enforces permissions", async () => {
    const publish = handle({ auth: "required", permission: "skill.publish" }, async () => json({}));
    expect((await call(publish, { headers: { cookie } })).status).toBe(403);
    const either = handle({ auth: "required", permission: ["skill.publish", "skill.create"] }, async () => json({}));
    expect((await call(either, { headers: { cookie } })).status).toBe(200);
  });
  it("requires the same origin on mutating requests", async () => {
    const handler = handle({ auth: "required" }, async () => json({}));
    const noOrigin = await call(handler, { method: "POST", headers: { cookie } });
    expect(noOrigin.status).toBe(403);
    expect((await body(noOrigin)).error?.code).toBe("cross_origin");
    const foreign = await call(handler, { method: "POST", headers: { cookie, origin: "https://elsewhere.example" } });
    expect(foreign.status).toBe(403);
    const same = await call(handler, { method: "POST", headers: { cookie, origin: "http://localhost:3001" } });
    expect(same.status).toBe(200);
    const behindProxy = await call(handler, { method: "POST", headers: { cookie, host: "docgen.example.com", "x-forwarded-proto": "https", origin: "https://docgen.example.com" } });
    expect(behindProxy.status).toBe(200);
  });
  it("parses and validates JSON bodies", async () => {
    const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
    const handler = handle({ auth: "none", body: schema }, async ({ body }) => json({ email: body.email }));
    const headers = { origin: "http://localhost:3001", "content-type": "application/json" };
    const ok = await call(handler, { method: "POST", headers, body: JSON.stringify({ email: "a@example.com", password: "x" }) });
    expect(await body(ok)).toEqual({ email: "a@example.com" });
    const wrongType = await call(handler, { method: "POST", headers: { origin: headers.origin, "content-type": "text/plain" }, body: "{}" });
    expect(wrongType.status).toBe(415);
    const notJson = await call(handler, { method: "POST", headers, body: "{nope" });
    expect(notJson.status).toBe(400);
    expect((await body(notJson)).error?.code).toBe("invalid_json");
    const invalid = await call(handler, { method: "POST", headers, body: JSON.stringify({ email: "nope", password: "" }) });
    expect(invalid.status).toBe(422);
    const details = (await body(invalid)).error?.details as { path: string }[];
    expect(details.map((d) => d.path).sort()).toEqual(["email", "password"]);
    const huge = await call(handler, { method: "POST", headers, body: JSON.stringify({ email: "a@example.com", password: "x".repeat(MAX_JSON_BODY_BYTES) }) });
    expect(huge.status).toBe(413);
  });
  it("maps HttpError, unexpected errors and timeouts", async () => {
    const conflict = handle({ auth: "none" }, async () => { throw new HttpError(409, "wrong_state", "Not in that state."); });
    const c = await call(conflict);
    expect(c.status).toBe(409);
    expect(await body(c)).toEqual({ error: { code: "wrong_state", message: "Not in that state." } });
    const boom = handle({ auth: "none" }, async () => { throw new Error("db exploded"); });
    const b = await call(boom);
    expect(b.status).toBe(500);
    expect(await body(b)).toEqual({ error: { code: "internal", message: "Something went wrong." } });
    const slow = handle({ auth: "none", timeoutMs: 5 }, async () => new Promise<Response>(() => {}));
    expect((await call(slow)).status).toBe(504);
  });
});

describe("readForm", () => {
  it("parses a multipart body under the limit and refuses the wrong type or an oversize body", async () => {
    const form = new FormData();
    form.set("kind", "reference");
    form.set("file", new File([new Uint8Array([1, 2, 3])], "a.pdf", { type: "application/pdf" }));
    const ok = await readForm(new Request("http://localhost/x", { method: "POST", body: form }), 10_000);
    expect(ok.get("kind")).toBe("reference");
    expect((ok.get("file") as File).name).toBe("a.pdf");
    await expect(readForm(new Request("http://localhost/x", { method: "POST", body: form }), 10)).rejects.toMatchObject({ status: 413 });
    await expect(readForm(new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))).rejects.toMatchObject({ status: 415 });
  });
  it("rejects a malformed multipart body with 400 invalid_form instead of a 500", async () => {
    const malformed = new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=x" },
      body: "this is not a valid multipart body",
    });
    await expect(readForm(malformed)).rejects.toMatchObject({ status: 400, code: "invalid_form" });
  });
});

describe("inlineFile()", () => {
  it("serves bytes inline with their type, length, the standard headers and an encoded filename", async () => {
    const response = inlineFile(new Uint8Array([1, 2, 3]), "image/png", "Study 24GR004 — p1.png");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''Study%2024GR004%20%E2%80%94%20p1.png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(inlineFile(new Uint8Array(), "application/pdf").headers.get("content-disposition")).toBeNull();
  });
});
