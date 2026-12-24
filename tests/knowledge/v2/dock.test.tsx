// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { AiDockProvider, useAiDock } from "@/components/AiDock";
import { renderRoute } from "./render";
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
it.each(["view=Ask", "tab=ask", "dock=open"])(
  "opens legacy Ask deep links and lets the reader close the dock: %s",
  (query) => {
    function Dock() {
      const { open, toggle } = useAiDock();
      return <button onClick={() => toggle(false)}>{open ? "Dock open" : "Dock closed"}</button>;
    }
    renderRoute(
      <AiDockProvider>
        <Dock />
      </AiDockProvider>,
      `/knowledge/sources/synthetic-a?${query}`,
    );
    expect(screen.getByText("Dock open")).toBeTruthy();
    fireEvent.click(screen.getByText("Dock open"));
    expect(screen.getByText("Dock closed")).toBeTruthy();
  },
);
