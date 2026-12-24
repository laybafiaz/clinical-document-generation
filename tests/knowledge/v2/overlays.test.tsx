// @vitest-environment jsdom
import React, { useState } from "react";
import { render, fireEvent, screen, cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Drawer } from "@/components/ui/Drawer";
import { Modal } from "@/components/ui/Modal";
afterEach(cleanup);
function Walk() {
  const [drawer, setDrawer] = useState(false),
    [modal, setModal] = useState(false);
  return (
    <>
      <button onClick={() => setDrawer(true)}>Review table</button>
      <Drawer open={drawer} title="Review" onClose={() => setDrawer(false)}>
        <button onClick={() => setModal(true)}>Report problem</button>
        <Modal open={modal} title="Confirm problem" onClose={() => setModal(false)}>
          <button>Send problem</button>
        </Modal>
      </Drawer>
    </>
  );
}
it("closes nested modal first and restores focus and scroll lock", () => {
  render(<Walk />);
  const trigger = screen.getByText("Review table");
  trigger.focus();
  fireEvent.click(trigger);
  const report = screen.getByText("Report problem");
  report.focus();
  fireEvent.click(report);
  expect(screen.getAllByRole("dialog")).toHaveLength(2);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "Confirm problem" })).toBeNull();
  expect(document.activeElement).toBe(report);
  expect(document.body.style.overflow).toBe("hidden");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(document.body.style.overflow).toBe("");
});
it("portals overlays outside the reading row", () => {
  const { container } = render(<Walk />);
  fireEvent.click(screen.getByText("Review table"));
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it("returns focus from a dismissed toast to the initiating control", async () => {
  const { Toaster } = await import("@/components/Toaster");
  const { toast } = await import("@/lib/client/toast");
  render(
    <>
      <button onClick={() => toast.success("Synthetic confirmation")}>Initiate</button>
      <Toaster />
    </>,
  );
  const trigger = screen.getByText("Initiate");
  trigger.focus();
  fireEvent.click(trigger);
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  dismiss.focus();
  fireEvent.click(dismiss);
  expect(document.activeElement).toBe(trigger);
});

it("cycles focus at both modal boundaries and makes the background inert", () => {
  const { container } = render(<Walk />);
  const original = container.inert;
  fireEvent.click(screen.getByText("Review table"));
  expect(container.inert).toBe(true);
  const close = screen.getByRole("button", { name: "Close Review" });
  const last = screen.getByText("Report problem");
  last.focus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
  screen.getByText("Review table").focus();
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(container.inert).toBe(original);
});
it("contains inside clicks and dismisses only the top layer on an outside click", () => {
  render(<Walk />);
  fireEvent.click(screen.getByText("Review table"));
  fireEvent.pointerDown(screen.getByText("Report problem"));
  expect(screen.getByRole("dialog", { name: "Review" })).toBeTruthy();
  fireEvent.click(screen.getByText("Report problem"));
  fireEvent.pointerDown(screen.getByText("Send problem"));
  expect(screen.getAllByRole("dialog")).toHaveLength(2);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog", { name: "Confirm problem" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Review" })).toBeTruthy();
});
it("restores inertness, scroll styles and removes listeners on unmount", () => {
  const background = document.createElement("button");
  background.inert = false;
  document.body.append(background);
  document.body.style.overflow = "auto";
  document.body.style.paddingRight = "7px";
  const { unmount } = render(<Walk />);
  fireEvent.click(screen.getByText("Review table"));
  expect(background.inert).toBe(true);
  unmount();
  expect(background.inert).toBe(false);
  expect(document.body.style.overflow).toBe("auto");
  expect(document.body.style.paddingRight).toBe("7px");
  background.focus();
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.pointerDown(background);
  expect(document.activeElement).toBe(background);
  background.remove();
  document.body.style.overflow = "";
  document.body.style.paddingRight = "";
});
it("expires toasts after three seconds and cancels pending expiry on unmount", async () => {
  const { vi } = await import("vitest");
  const { act } = await import("@testing-library/react");
  const { Toaster } = await import("@/components/Toaster");
  const { toast } = await import("@/lib/client/toast");
  vi.useFakeTimers();
  try {
    const { unmount } = render(<Toaster />);
    act(() => toast.success("Timed confirmation"));
    act(() => vi.advanceTimersByTime(2999));
    expect(screen.getByText("Timed confirmation")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("Timed confirmation")).toBeNull();
    act(() => toast.success("Pending confirmation"));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
