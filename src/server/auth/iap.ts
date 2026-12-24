import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { normalizeEmail } from "../../shared/email";

// Identity-Aware Proxy sign-in. The load balancer proves the corporate account
// and forwards a signed JWT; the e-mail comes from that JWT and nowhere else.
// The unsigned X-Goog-Authenticated-User-Email header is never read.
export const IAP_JWKS_URL = "https://www.gstatic.com/iap/verify/public_key-jwk";
export const IAP_ISSUER = "https://cloud.google.com/iap";

export type IapCode = "sso_not_configured" | "iap_unavailable" | "invalid_token" | "profile_incomplete";

export class IapError extends Error {
  constructor(public readonly code: IapCode) {
    super(code);
    this.name = "IapError";
  }
}

let remoteKeys: JWTVerifyGetKey | undefined;
export function iapKeys(): JWTVerifyGetKey {
  // jose caches the key set and refetches on an unknown kid.
  return (remoteKeys ??= createRemoteJWKSet(new URL(IAP_JWKS_URL)));
}

export async function emailFromAssertion(
  assertion: string | null | undefined,
  options: { audience: string; keys?: JWTVerifyGetKey },
): Promise<string> {
  if (!options.audience) throw new IapError("sso_not_configured");
  if (!assertion) throw new IapError("iap_unavailable");
  let email: unknown;
  try {
    const { payload } = await jwtVerify(assertion, options.keys ?? iapKeys(), {
      issuer: IAP_ISSUER,
      audience: options.audience,
      algorithms: ["ES256"],
    });
    email = payload.email;
  } catch {
    throw new IapError("invalid_token");
  }
  const normalized = normalizeEmail(typeof email === "string" ? email : "");
  if (!normalized.includes("@")) throw new IapError("profile_incomplete");
  return normalized;
}
