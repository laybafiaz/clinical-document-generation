import { expect, it } from "vitest";
import { requireKnowledgePage } from "@/server/knowledge/v2/access";
import type { User } from "@/server/users/store";
it.each(["document-creator", "skills-creator", "business-admin", ""] as const)(
  "refuses direct Benchmarks entry for %s",
  (persona) =>
    expect(() => requireKnowledgePage({ persona, status: "active" } as User, "knowledge-benchmarks")).toThrow(),
);
it("allows only canonical administrator", () =>
  expect(() =>
    requireKnowledgePage({ persona: "administrator", status: "active" } as User, "knowledge-benchmarks"),
  ).not.toThrow());
