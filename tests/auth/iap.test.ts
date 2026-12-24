import { beforeAll, describe, expect, it } from "vitest";
import { emailFromAssertion, IapError } from "@/server/auth/iap";
import { testIapKeys, type TestIapKeys } from "../support/jwt";

const AUD = "/projects/123456789012/global/backendServices/67401";
let iap: TestIapKeys;
beforeAll(async () => {
  iap = await testIapKeys();
});

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof IapError ? error.code : `unexpected ${String(error)}`;
  }
};

describe("IAP assertion", () => {
  it("returns the normalised e-mail of a valid assertion", async () => {
    const token = await iap.sign({ aud: AUD, email: " Maya.Patel@example.com " });
    await expect(emailFromAssertion(token, { audience: AUD, keys: iap.keys })).resolves.toBe("maya.patel@example.com");
  });
  it("fails closed when the audience is not configured or the header is missing", async () => {
    const token = await iap.sign({ aud: AUD, email: "a@example.com" });
    expect(await code(emailFromAssertion(token, { audience: "", keys: iap.keys }))).toBe("sso_not_configured");
    expect(await code(emailFromAssertion(null, { audience: AUD, keys: iap.keys }))).toBe("iap_unavailable");
    expect(await code(emailFromAssertion("", { audience: AUD, keys: iap.keys }))).toBe("iap_unavailable");
  });
  it("rejects a wrong audience, issuer, signer, an expired token and garbage", async () => {
    const other = await iap.sign({ aud: "/projects/1/global/backendServices/2", email: "a@example.com" });
    expect(await code(emailFromAssertion(other, { audience: AUD, keys: iap.keys }))).toBe("invalid_token");
    const issuer = await iap.sign({ aud: AUD, email: "a@example.com", iss: "https://accounts.google.com" });
    expect(await code(emailFromAssertion(issuer, { audience: AUD, keys: iap.keys }))).toBe("invalid_token");
    const unknown = await iap.signWithUnknownKey({ aud: AUD, email: "a@example.com" });
    expect(await code(emailFromAssertion(unknown, { audience: AUD, keys: iap.keys }))).toBe("invalid_token");
    const expired = await iap.sign({ aud: AUD, email: "a@example.com", iat: 1000, exp: 2000 });
    expect(await code(emailFromAssertion(expired, { audience: AUD, keys: iap.keys }))).toBe("invalid_token");
    expect(await code(emailFromAssertion("not.a.jwt", { audience: AUD, keys: iap.keys }))).toBe("invalid_token");
  });
  it("refuses an assertion without a usable e-mail claim", async () => {
    const noEmail = await iap.sign({ aud: AUD, email: "" });
    expect(await code(emailFromAssertion(noEmail, { audience: AUD, keys: iap.keys }))).toBe("profile_incomplete");
    const notEmail = await iap.sign({ aud: AUD, email: "maya" });
    expect(await code(emailFromAssertion(notEmail, { audience: AUD, keys: iap.keys }))).toBe("profile_incomplete");
  });
});
