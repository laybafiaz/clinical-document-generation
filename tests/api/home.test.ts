import { afterEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps } from "@/server/deps";
import { GET as home } from "../../src/app/api/home/route";
import { testConfig } from "../support/env";
import { request, seedRoster } from "../support/skills";

afterEach(() => setDeps(undefined));

describe("GET /api/home", () => {
  it("answers the signed-in caller with their persona's landing payload", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase());
    const roster = await seedRoster(deps);
    setDeps(deps);
    const response = await home(request("/api/home", "GET", roster.cookie(roster.maya)));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      persona: "skills-creator",
      name: "Maya Patel",
      allowed_pages: ["home", "skills", "skill", "playground"],
      favorites: [],
    });
    expect((await home(request("/api/home", "GET", ""))).status).toBe(401);
  });
});
