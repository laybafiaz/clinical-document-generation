import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { resetConfig } from "@/server/config";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  resetConfig();
  vi.restoreAllMocks();
});

describe("instrumentation", () => {
  it("ends the process when the configuration is invalid, so a broken server never takes traffic", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.DOCFORGE_AUTH_MODE = "ping";
    resetConfig();
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(register()).rejects.toThrow("exit 1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(String(logged.mock.calls[0][0])).toContain('DOCFORGE_AUTH_MODE must be \\"iap\\" or \\"dev\\"');
  });
  it("starts normally with a valid configuration", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.DOCFORGE_AUTH_MODE = "dev";
    resetConfig();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await expect(register()).resolves.toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });
  it("does nothing outside the Node runtime", async () => {
    process.env.NEXT_RUNTIME = "edge";
    process.env.DOCFORGE_AUTH_MODE = "ping";
    resetConfig();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await expect(register()).resolves.toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });
});
