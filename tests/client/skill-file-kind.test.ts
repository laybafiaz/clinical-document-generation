// The chat's file role selector calls PATCH /api/skills/{id}/files/{fileId} (backend.updateSkillFileKind).
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendError, backend } from "@/lib/client/backend";

afterEach(() => vi.restoreAllMocks());

describe("changing a file's role from the chat", () => {
  it("sends the role and returns the whole skill, intake included", async () => {
    const detail = { id: "s 1", files: [{ id: "f1", name: "Template_XY1234.docx", kind: "template", stage: "creation" }], intake: { items: [], next: null, open_for_submit: [] } };
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(detail), { status: 200, headers: { "content-type": "application/json" } }));
    expect(await backend.updateSkillFileKind("s 1", "f1", "template")).toMatchObject({ intake: { open_for_submit: [] } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/skills/s%201/files/f1");
    expect(init).toMatchObject({ method: "PATCH", body: JSON.stringify({ kind: "template" }) });
  });

  it("fails with the server's refusal", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: { code: "needs_new_version", message: "Start a new version." } }), { status: 409, headers: { "content-type": "application/json" } }));
    await expect(backend.updateSkillFileKind("s1", "f1", "training")).rejects.toBeInstanceOf(BackendError);
  });
});
