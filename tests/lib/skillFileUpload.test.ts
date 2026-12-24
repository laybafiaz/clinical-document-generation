import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/client/backend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/backend")>()),
  authHeaders: () => ({ "X-CSRF-Token": "csrf-1" }),
}));

import { UploadError } from "@/lib/client/documentFiles";
import { uploadSkillFileWithProgress } from "@/lib/client/skillFileUpload";
import { guessFileKind, stageOfKind } from "@/lib/skillOptimize";

class FakeRequest {
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: FormData | null = null;
  status = 0;
  responseText = "";
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: FormData) {
    this.body = body;
  }
  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

describe("a file attached in the Skill Studio chat", () => {
  it("is sent with its kind, stage and chosen flag, and reports its progress up to the end", async () => {
    const xhr = new FakeRequest();
    const progress: number[] = [];
    const result = uploadSkillFileWithProgress(
      "skill 1",
      new File(["x"], "USPI.pdf"),
      { kind: "template", stage: "creation", kindChosen: true, onProgress: (fraction) => progress.push(fraction) },
      () => xhr as unknown as XMLHttpRequest,
    );
    expect([xhr.method, xhr.url, xhr.headers["X-CSRF-Token"]]).toEqual(["POST", "/api/skills/skill%201/files", "csrf-1"]);
    expect(["kind", "stage", "on_conflict", "kind_chosen"].map((key) => xhr.body?.get(key))).toEqual(["template", "creation", "cancel", "1"]);
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 200 });
    xhr.respond(200, { id: "skill 1", files: [] });
    expect(await result).toEqual({ id: "skill 1", files: [] });
    expect(progress).toEqual([0.25, 1]);
  });

  it("rejects with the server's code, so a name the skill already has can be asked about", async () => {
    const xhr = new FakeRequest();
    const result = uploadSkillFileWithProgress("s1", new File(["x"], "USPI.pdf"), { kind: "reference", stage: "creation" }, () => xhr as unknown as XMLHttpRequest);
    expect(xhr.body?.get("kind_chosen")).toBeNull();
    xhr.respond(409, { error: { code: "file_exists", message: "A file with that name already exists. Replace it, keep both, or cancel." } });
    const error = await result.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(UploadError);
    expect(error).toMatchObject({ status: 409, code: "file_exists" });
  });

  it("starts as the kind its name suggests, which the creator can change", () => {
    expect(guessFileKind("SRD Template with Navigation Menu.docx")).toBe("template");
    expect(guessFileKind("SRD_1_ground truth.docx")).toBe("training");
    expect(guessFileKind("Publication_01.pdf")).toBe("reference");
    expect(stageOfKind("training")).toBe("training");
    expect(stageOfKind("reference")).toBe("creation");
  });
});
