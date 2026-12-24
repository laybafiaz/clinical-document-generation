import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Config } from "../config";
import { normalizeEmail } from "../../shared/email";

// A session is a signed cookie, nothing server-side: `<payload>.<signature>`,
// both base64url, HMAC-SHA256 with SESSION_SECRET over the payload text. This
// is the web app's own session format.
export interface Session {
  email: string;
  persona: string;
  // Echoed by the client in X-CSRF-Token on unsafe requests.
  csrf: string;
  iat: number;
  exp: number;
}

export const TOKEN_FORMAT = "<base64url JSON {v:1,email,persona,csrf,iat,exp}>.<base64url HMAC-SHA256(secret, payload)>";
const B64URL = /^[A-Za-z0-9_-]+$/;
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createSession(config: Config, user: { email: string; persona: string }, now = nowSeconds()): { token: string; session: Session } {
  const session: Session = {
    email: normalizeEmail(user.email),
    persona: user.persona,
    csrf: randomBytes(24).toString("base64url"),
    iat: now,
    exp: now + config.sessionTtlSeconds,
  };
  const payload = Buffer.from(JSON.stringify({ v: 1, ...session })).toString("base64url");
  return { token: `${payload}.${sign(config.sessionSecret, payload)}`, session };
}

export function verifySession(config: Config, token: string | null | undefined, now = nowSeconds()): Session | null {
  if (!token || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every((part) => B64URL.test(part))) return null;
  const [payload, signature] = parts;
  const expected = sign(config.sessionSecret, payload);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    if (data.v !== 1) return null;
    const { email, persona, csrf, iat, exp } = data;
    if (typeof email !== "string" || typeof csrf !== "string" || !Number.isInteger(iat) || !Number.isInteger(exp)) return null;
    if ((exp as number) <= now || (exp as number) - (iat as number) > config.sessionTtlSeconds) return null;
    return { email: normalizeEmail(email), persona: typeof persona === "string" ? persona : "", csrf, iat: iat as number, exp: exp as number };
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) {
      try {
        return decodeURIComponent(trimmed.slice(name.length + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function sessionCookie(config: Config, token: string | null): string {
  const attributes = [
    `${config.sessionCookieName}=${token ?? ""}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${token ? config.sessionTtlSeconds : 0}`,
  ];
  if (config.secureCookies) attributes.push("Secure");
  return attributes.join("; ");
}

export function expiresAt(session: Session): string {
  return new Date(session.exp * 1000).toISOString();
}
