// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SiteFooter } from "@/components/SiteFooter";
import { NotAllowed } from "@/components/ui/NotAllowed";

afterEach(cleanup);

it("shows the DocGen footer with the copyright and the prototype notice", () => {
  render(<SiteFooter />);
  const footer = screen.getByRole("contentinfo");
  expect(footer.textContent).toContain("DocGen");
  expect(footer.textContent).toContain(`Copyright © ${new Date().getFullYear()} DocGen.`);
  expect(footer.textContent).toContain("Prototype · synthetic data only.");
  expect(footer.querySelector("a")).toBeNull();
});

it("keeps the footer on the not-allowed page, below the message", () => {
  render(<NotAllowed />);
  expect(screen.getByRole("heading", { name: "Not allowed" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Return home" })).toBeTruthy();
  expect(screen.getByRole("contentinfo").textContent).toContain("Prototype · synthetic data only.");
});
