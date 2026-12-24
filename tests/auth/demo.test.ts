import { describe, expect, it } from "vitest";
import { DEMO_ACCOUNTS, isDemoAccount, passwordLoginEnabled } from "@/server/auth/demo";
import { iapTestConfig, testConfig } from "../support/env";

describe("demo roster", () => {
  it("knows the four seeded personas and the inactive demo account", () => {
    expect(DEMO_ACCOUNTS.map((a) => a.email)).toEqual([
      "sarah.chen@example.com",
      "maya.patel@example.com",
      "jordan.lee@example.com",
      "alex.rivera@example.com",
      "sam.nguyen@example.com",
    ]);
    expect(DEMO_ACCOUNTS.find((a) => a.email === "sam.nguyen@example.com")?.status).toBe("inactive");
    expect(isDemoAccount(" Maya.Patel@example.com ")).toBe(true);
    expect(isDemoAccount("oscar.kennis@example.com")).toBe(false);
  });
  it("offers the password form in dev mode and in iap mode only when demo login is on", () => {
    expect(passwordLoginEnabled(testConfig())).toBe(true);
    expect(passwordLoginEnabled(iapTestConfig())).toBe(false);
    expect(passwordLoginEnabled(iapTestConfig({ iapDemoLogin: true }))).toBe(true);
  });
});
