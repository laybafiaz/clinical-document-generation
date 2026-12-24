import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { IAP_ISSUER } from "@/server/auth/iap";

// jose 6 does not export `KeyLike`; alias the type `SignJWT#sign` actually accepts.
type SigningKey = Parameters<SignJWT["sign"]>[0];

export interface TestIapKeys {
  keys: JWTVerifyGetKey;
  // Signs an IAP-shaped assertion; override `iss`, `aud`, `exp` to test refusals.
  sign(claims: JWTPayload & { aud: string }): Promise<string>;
  // A second key the key set does not know, for "wrong signer" tests.
  signWithUnknownKey(claims: JWTPayload & { aud: string }): Promise<string>;
}

export async function testIapKeys(): Promise<TestIapKeys> {
  const known = await generateKeyPair("ES256");
  const unknown = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(known.publicKey)), kid: "test-key", alg: "ES256", use: "sig" };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const sign = (key: SigningKey, kid: string) => async (claims: JWTPayload & { aud: string }) =>
    new SignJWT({ email: claims.email, ...claims })
      .setProtectedHeader({ alg: "ES256", kid })
      .setIssuer(claims.iss ?? IAP_ISSUER)
      .setAudience(claims.aud)
      .setIssuedAt(claims.iat ?? Math.floor(Date.now() / 1000))
      .setExpirationTime(claims.exp ?? Math.floor(Date.now() / 1000) + 300)
      .sign(key);
  return { keys, sign: sign(known.privateKey, "test-key"), signWithUnknownKey: sign(unknown.privateKey, "other-key") };
}
