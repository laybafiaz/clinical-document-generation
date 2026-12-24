// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PagePager } from "@/components/knowledge/sources/PagePager";
afterEach(cleanup);
it("supports 400 page positions and validates jump inputs", () => {
  const onPage = vi.fn();
  render(
    <PagePager
      pages={400}
      page={21}
      onPage={onPage}
      flaggedPages={new Set([9])}
      figurePages={new Set()}
      hitPages={new Set()}
    />,
  );
  expect(screen.getByLabelText("Page 9, flagged table")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Page number"), { target: { value: "401" } });
  fireEvent.keyDown(screen.getByLabelText("Page number"), { key: "Enter" });
  expect(onPage).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeTruthy();
});
