// @vitest-environment jsdom
// "Download conversation" in the Skill Studio's chat header (components/ConversationDownload.tsx) and the client call
// behind it (lib/client/backend.ts skillSessionTranscript).
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationDownload } from "@/components/ConversationDownload";
import { BackendError, backend } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the conversation download menu", () => {
  it("offers each format, and saves the file under the name the server gives", async () => {
    const download = vi.spyOn(backend, "skillSessionTranscript").mockResolvedValue({ blob: new Blob(["# Conversation log"]), fileName: "QZ-4471_brief_conversation.md" });
    const success = vi.spyOn(toast, "success").mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:log"), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    render(<ConversationDownload sessionId="sks-1" />);
    const trigger = screen.getByRole("button", { name: "Download conversation" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(trigger);
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["Markdown (.md)", "Word (.docx)", "JSON (.json)"]);
    expect(document.activeElement?.textContent).toBe("Markdown (.md)");

    fireEvent.click(screen.getByRole("menuitem", { name: "Word (.docx)" }));
    await waitFor(() => expect(success).toHaveBeenCalledWith("Conversation downloaded"));
    expect(download).toHaveBeenCalledWith("sks-1", "docx");
    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape, and says why a download was refused", async () => {
    vi.spyOn(backend, "skillSessionTranscript").mockRejectedValue(new BackendError("You cannot access another user's session.", 403, "session_forbidden"));
    const error = vi.spyOn(toast, "error").mockImplementation(() => undefined);
    render(<ConversationDownload sessionId="sks-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Download conversation" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Download conversation" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "JSON (.json)" }));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(String(error.mock.calls[0][0])).toContain("another user's session");
  });

  it("is disabled while the chat is busy", () => {
    render(<ConversationDownload sessionId="sks-1" disabled />);
    expect((screen.getByRole("button", { name: "Download conversation" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("skillSessionTranscript", () => {
  it("asks for the format and reads the file name from Content-Disposition", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-type": "application/json", "content-disposition": "attachment; filename*=UTF-8''QZ-4471_brief_conversation.json" } }),
    );
    const file = await backend.skillSessionTranscript("sks-1", "json");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/skill-sessions/sks-1/transcript?format=json");
    expect(file.fileName).toBe("QZ-4471_brief_conversation.json");
  });

  it("throws the server's refusal", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: { code: "session_forbidden", message: "You cannot access another user's session." } }), { status: 403 }));
    await expect(backend.skillSessionTranscript("sks-1", "md")).rejects.toMatchObject({ status: 403, code: "session_forbidden" });
  });
});
