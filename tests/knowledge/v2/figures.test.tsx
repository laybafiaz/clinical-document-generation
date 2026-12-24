import { expect, it } from "vitest";
import { figureName } from "@/lib/knowledge/figures";
it("requires safe service figure references", () => {
  expect(figureName("figures/f001.png")).toBe("f001.png");
  expect(figureName("figures/../secret.png")).toBeNull();
  expect(figureName("https://foreign.invalid/f001.png")).toBeNull();
});
