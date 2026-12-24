import { readConfig, type Config } from "@/server/config";

// A dev-mode configuration with a fixed secret, so tokens are reproducible
// across tests. Override individual fields per test.
export function testConfig(overrides: Partial<Config> = {}): Config {
  return { ...readConfig({ SESSION_SECRET: "t".repeat(40) }), ...overrides };
}

// An iap-mode configuration against the in-memory database (the mode check
// that forbids this in production is bypassed on purpose for unit tests).
export function iapTestConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...testConfig(),
    authMode: "iap",
    iapAudience: "/projects/123456789012/global/backendServices/67401",
    secureCookies: true,
    ...overrides,
  };
}
