import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { makeDeps } from "@/server/deps";
import { MemoryDatabase } from "@/server/data/memory";
import { testConfig } from "../../support/env";

it("has no legacy dependency or direct knowledge store", () => {
  expect("knowledge" in makeDeps(testConfig(), new MemoryDatabase())).toBe(false);
  expect(existsSync("src/server/knowledge/store")).toBe(false);
  expect(existsSync("src/server/knowledge/toolService.ts")).toBe(false);
  expect(existsSync("src/server/knowledge/v2/legacy.ts")).toBe(false);
});
it("source code does not restore old readers or tool paths", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  for (const file of walk("src")) {
    const source = readFileSync(file, "utf8");
    expect(source, file).not.toMatch(/BigQueryKnowledgeStore|knowledgeStoreFor|retained_ccms|["\x27`]\/tool\//);
  }
});
