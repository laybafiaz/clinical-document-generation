// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ViewerSplit } from "@/components/knowledge/sources/ViewerSplit";
afterEach(cleanup);
it("hides and shows the page without losing reading content", () => {
  render(
    <ViewerSplit
      viewerId="synthetic-a"
      content={<p>Printed section</p>}
      page={(toggle) => (
        <>
          {toggle}
          <p>Printed page</p>
        </>
      )}
    />,
  );
  fireEvent.click(screen.getByText("Hide page"));
  expect(screen.getByText("Printed section")).toBeTruthy();
  expect(screen.getByText("Printed page").closest("[hidden]")).not.toBeNull();
  fireEvent.click(screen.getByText("Show page"));
  expect(screen.getByText("Printed page")).toBeTruthy();
});

import { act, waitFor } from "@testing-library/react";
import { beforeEach, vi } from "vitest";
let width = 1000;
let resize: () => void;
beforeEach(() => {
  width = 1000;
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    width,
    height: 800,
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: 800,
    toJSON: () => ({}),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId: number;
      constructor(type: string, options: PointerEventInit) {
        super(type, options);
        this.pointerId = options.pointerId ?? 1;
      }
    },
  );
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => true;
  HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function split() {
  return render(
    <ViewerSplit
      viewerId="synthetic-a"
      content={<p>Reading content</p>}
      page={(toggle) => (
        <>
          {toggle}
          <p>Page image</p>
        </>
      )}
    />,
  );
}
const divider = () => screen.findByRole("separator");
it("drags the divider, persists width, and stops movement on cancellation", async () => {
  const { container } = split();
  const handle = await divider();
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 600 });
  expect(container.querySelector('[data-dragging="true"]')).toBeTruthy();
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500 });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(48);
  expect(Number(localStorage.getItem("knowledge:viewer-split:synthetic-a"))).toBeGreaterThan(48);
  fireEvent.pointerCancel(handle, { pointerId: 1 });
  expect(container.querySelector('[data-dragging="true"]')).toBeNull();
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 200 });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(48);
});
it("supports keyboard limits and double-click reset", async () => {
  split();
  const handle = await divider();
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(handle.getAttribute("aria-valuenow")).toBe("43");
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(handle.getAttribute("aria-valuenow")).toBe("38");
  fireEvent.keyDown(handle, { key: "Home" });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(Math.round(Number(handle.getAttribute("aria-valuemax"))));
  fireEvent.keyDown(handle, { key: "End" });
  expect(Number(handle.getAttribute("aria-valuenow"))).toBe(Math.round(Number(handle.getAttribute("aria-valuemin"))));
  fireEvent.doubleClick(handle);
  expect(handle.getAttribute("aria-valuenow")).toBe("38");
});
it("remeasures on resize, cancels dragging, and stacks panes at narrow widths", async () => {
  const { container } = split();
  const handle = await divider();
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: 600 });
  width = 500;
  act(() => {
    resize();
    window.dispatchEvent(new Event("resize"));
  });
  expect(container.querySelector('[data-viewer-layout="stacked"]')).toBeTruthy();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(container.querySelector('[data-dragging="true"]')).toBeNull();
  expect(screen.getByText("Reading content")).toBeTruthy();
  expect(screen.getByText("Page image").closest("[hidden]")).toBeNull();
  width = 1200;
  act(() => resize());
  await waitFor(() => expect(container.querySelector('[data-viewer-layout="split"]')).toBeTruthy());
  expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("38");
});
it.each(["{bad", '"wide"', "999", "null"])("ignores corrupt stored widths %s", async (value) => {
  localStorage.setItem("knowledge:viewer-split:synthetic-a", value);
  split();
  expect((await divider()).getAttribute("aria-valuenow")).toBe("38");
});
