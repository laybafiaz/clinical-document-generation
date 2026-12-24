import { describe, expect, it } from "vitest";
import {
  ATTACH_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  TEST_RESULT_EXTENSIONS,
  acceptFor,
  screenSkillUploads,
  skillUploadProblem,
  supportedTypes,
  uploadResolvingNameClash,
  type NameClashChoice,
} from "@/lib/skillUploads";
import { ALLOWED_FILE_EXTENSIONS } from "@/server/skills/files";

const MB = 1024 * 1024;
const file = (name: string, size = 10) => ({ name, size });

describe("an upload whose name the skill already has (DF-9)", () => {
  const clash = Object.assign(new Error("A file with that name already exists. Replace it, keep both, or cancel."), { code: "file_exists" });
  const sender = () => {
    const calls: NameClashChoice[] = [];
    const send = async (onConflict: NameClashChoice) => {
      calls.push(onConflict);
      if (onConflict === "cancel") throw clash;
      return `sent with ${onConflict}`;
    };
    return { calls, send };
  };

  it("asks, then sends again with the answer: replace or keep both", async () => {
    for (const answer of ["replace", "keep"] as const) {
      const { calls, send } = sender();
      const asked: string[] = [];
      const result = await uploadResolvingNameClash(send, "USPI.pdf", async (name) => {
        asked.push(name);
        return answer;
      });
      expect([result, calls, asked]).toEqual([`sent with ${answer}`, ["cancel", answer], ["USPI.pdf"]]);
    }
  });

  it("sends nothing more when cancelled, never asks without a clash, and passes any other refusal on", async () => {
    const { calls, send } = sender();
    expect(await uploadResolvingNameClash(send, "USPI.pdf", async () => "cancel")).toBeNull();
    expect(calls).toEqual(["cancel"]);
    let asked = false;
    expect(await uploadResolvingNameClash(async () => "ok", "a.pdf", async () => ((asked = true), "keep"))).toBe("ok");
    expect(asked).toBe(false);
    const refused = Object.assign(new Error("File type is not supported."), { code: "unsupported_file_type" });
    await expect(uploadResolvingNameClash(async () => Promise.reject(refused), "a.exe", async () => "keep")).rejects.toBe(refused);
  });
});

describe("skill upload checks", () => {
  it("offers what each button took before, all within what the server takes", () => {
    expect(acceptFor(DOCUMENT_EXTENSIONS)).toBe(".pdf,.md,.json,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.gif,.webp");
    expect(acceptFor(ATTACH_EXTENSIONS)).toBe(".pdf,.md,.json,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.mp4,.mov,.webm");
    expect([...TEST_RESULT_EXTENSIONS].sort()).toEqual([...ALLOWED_FILE_EXTENSIONS].sort());
  });

  it("names the supported types in plain words", () => {
    expect(supportedTypes(DOCUMENT_EXTENSIONS)).toBe("PDF, Markdown, JSON, Word, PowerPoint, Excel, PNG, JPG, GIF and WebP");
    expect(supportedTypes(TEST_RESULT_EXTENSIONS)).toContain("CSV, Excel");
    expect(supportedTypes([".pdf"])).toBe("PDF");
  });

  it("refuses a type the button does not offer, whatever its case, and a name with no extension", () => {
    expect(skillUploadProblem(file("report.zip"), TEST_RESULT_EXTENSIONS)).toBe(
      `report.zip can't be uploaded. Supported types are ${supportedTypes(TEST_RESULT_EXTENSIONS)}.`,
    );
    expect(skillUploadProblem(file("results.xls"), DOCUMENT_EXTENSIONS)).toMatch(/^results\.xls can't be uploaded/);
    expect(skillUploadProblem(file("results.xlsx"), DOCUMENT_EXTENSIONS)).toBeNull();
    expect(skillUploadProblem(file("results.xlsx"), ATTACH_EXTENSIONS)).toBeNull();
    expect(skillUploadProblem(file("results.csv"), ATTACH_EXTENSIONS)).toMatch(/^results\.csv can't be uploaded/);
    expect(skillUploadProblem(file("clip.mp4"), DOCUMENT_EXTENSIONS)).toMatch(/^clip\.mp4 can't be uploaded/);
    expect(skillUploadProblem(file("README"), TEST_RESULT_EXTENSIONS)).toMatch(/^README can't be uploaded/);
    expect(skillUploadProblem(file(".pdf"), TEST_RESULT_EXTENSIONS)).toMatch(/can't be uploaded/);
    expect(skillUploadProblem(file("USPI.PDF"), DOCUMENT_EXTENSIONS)).toBeNull();
    expect(skillUploadProblem(file("results.xlsx"), TEST_RESULT_EXTENSIONS)).toBeNull();
    expect(skillUploadProblem(file("walkthrough.mov"), TEST_RESULT_EXTENSIONS)).toBeNull();
  });

  it("takes a file of exactly 25 MB and refuses an empty or larger one", () => {
    expect(skillUploadProblem(file("ok.pdf", 25 * MB), DOCUMENT_EXTENSIONS)).toBeNull();
    expect(skillUploadProblem(file("big.pdf", 26 * MB), DOCUMENT_EXTENSIONS)).toBe("big.pdf is 26.0 MB. A file can be at most 25 MB.");
    expect(skillUploadProblem(file("big.pdf", 25 * MB + 1), DOCUMENT_EXTENSIONS)).toMatch(/at most 25 MB/);
    expect(skillUploadProblem(file("empty.md", 0), DOCUMENT_EXTENSIONS)).toBe("empty.md is empty.");
  });

  it("sends the good files and holds back the rest, in the order picked", () => {
    const picked = [file("a.pdf"), file("b.exe"), file("c.md"), file("d.pdf", 30 * MB)];
    const { accepted, warnings } = screenSkillUploads(picked, DOCUMENT_EXTENSIONS);
    expect(accepted.map((item) => item.name)).toEqual(["a.pdf", "c.md"]);
    expect(warnings).toEqual([expect.stringMatching(/^b\.exe can't be uploaded/), "d.pdf is 30.0 MB. A file can be at most 25 MB."]);
    expect(screenSkillUploads([file("a.pdf")], DOCUMENT_EXTENSIONS)).toEqual({ accepted: [file("a.pdf")], warnings: [] });
  });
});
