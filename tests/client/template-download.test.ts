// @vitest-environment jsdom
// The Word download's first try (components/SkillDocumentReview.tsx downloadTemplateDocument): the server's export
// into the skill's template, and when the browser builds the file instead.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadTemplateDocument } from "@/components/SkillDocumentReview";

const clicks: string[] = [];

beforeEach(() => {
  clicks.length = 0;
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:docx"), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(this.download);
  });
});
afterEach(() => vi.restoreAllMocks());

const reply = (status: number, body: BodyInit, headers: Record<string, string> = {}) => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status, headers }));

describe("the Word download through the skill's template", () => {
  it("saves the server's file under the name it gives", async () => {
    const fetch = reply(200, new Uint8Array([80, 75]), { "content-disposition": "attachment; filename*=UTF-8''PK_Brief_Document_2.docx" });
    expect(await downloadTemplateDocument("s1", "it 1")).toBe(true);
    expect(fetch).toHaveBeenCalledWith("/api/skills/s1/iterations/it%201/export?format=docx", { credentials: "include" });
    expect(clicks).toEqual(["PK_Brief_Document_2.docx"]);
  });

  it("leaves the file to the browser when the skill has no Word template, or the server is not reached", async () => {
    reply(409, JSON.stringify({ error: { code: "no_template", message: "No template." } }));
    expect(await downloadTemplateDocument("s1", "it1")).toBe(false);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await downloadTemplateDocument("s1", "it1")).toBe(false);
    expect(clicks).toEqual([]);
  });

  it("fails on any other refusal", async () => {
    reply(409, JSON.stringify({ error: { code: "skill_busy", message: "Busy." } }));
    await expect(downloadTemplateDocument("s1", "it1")).rejects.toThrow();
    reply(500, JSON.stringify({ error: { code: "template_export_failed", message: "Failed." } }));
    await expect(downloadTemplateDocument("s1", "it1")).rejects.toThrow();
  });
});
