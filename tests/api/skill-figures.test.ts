// Images copied from a test run's source files into the test document (stories 4 and 10, DF-407), through the
// test-document route, and the route that serves them.
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { MemoryGenAI } from "@/server/genai/vertex";
import { pixelsToPng } from "@/server/skills/figures";
import { documentFilePath } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { POST as iterate } from "../../src/app/api/skills/[skillId]/iterations/route";
import { GET as figure } from "../../src/app/api/skills/[skillId]/files/[fileId]/figures/[index]/route";
import { GET as readSkill } from "../../src/app/api/skills/[skillId]/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let genai: MemoryGenAI;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const PNG = pixelsToPng(80, 80, 1, new Uint8Array(80 * 80).fill(90), false)!;

beforeEach(async () => {
  genai = new MemoryGenAI();
  deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai });
  roster = await seedRoster(deps);
  setDeps(deps);
  await deps.skills.append(
    SkillRecord.parse({
      id: "s1",
      name: "PK Brief",
      owner: roster.maya.email,
      status: "mvp-review",
      description: "Writes a PK brief.",
      instructions: "Show the exposure figure.",
      testers: [{ email: roster.sarah.email, name: roster.sarah.name }],
      files: [{ id: "f1", name: "study.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email }],
    }),
    [],
    { writeKind: "manual_save", createdBy: "" },
  );
  await deps.objects.writeBytes(documentFilePath("s1", "study.docx"), zipSync({ "word/document.xml": strToU8("<w:document/>"), "word/media/image1.png": PNG }), "application/zip");
});
afterEach(() => setDeps(undefined));

const generate = () => iterate(request("/api/skills/s1/iterations", "POST", roster.cookie(roster.maya), {}), withParams({ skillId: "s1" }));
const fetchFigure = (cookie: string, index: string) => figure(request(`/api/skills/s1/files/f1/figures/${index}`, "GET", cookie), withParams({ skillId: "s1", fileId: "f1", index }));

describe("a figure in a test document", () => {
  it("is shown to the model, placed where it writes the marker, and linked to its source file", async () => {
    genai.script("# PK Brief\n\n## Exposure\n\nExposure rose with dose.\n\n[[FIGURE F1]]\n\n[[PAGE BREAK]]\n\n## Two\n\nText.\n\n[[PAGE BREAK]]\n\n## Three\n\nText.");
    const response = await generate();
    expect(response.status).toBe(200);
    const sent = genai.requests[0].contents;
    expect(sent.some((part) => "text" in part && part.text === "--- Figure F1 (from attached document 1) ---")).toBe(true);
    expect(sent.filter((part) => "inlineData" in part && part.inlineData.mimeType === "image/png")).toHaveLength(1);
    const output = (await response.json()).iterations.at(-1).output;
    expect(output).toContain("![Figure 1 from study.docx](/api/skills/s1/files/f1/figures/1)");
    expect(output).toContain("*Source: [study.docx](/api/skills/s1/files/f1)*");
    expect(output).not.toContain("[[FIGURE");
  });

  it("is served as an image to the owner, and not to a tester blind to the creator's files", async () => {
    genai.script("Body");
    await generate();
    const shown = await fetchFigure(roster.cookie(roster.maya), "1");
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await shown.arrayBuffer())).toEqual(PNG);
    expect((await fetchFigure(roster.cookie(roster.sarah), "1")).status).toBe(404);
    expect((await fetchFigure(roster.cookie(roster.jordan), "1")).status).toBe(200);
    expect((await fetchFigure(roster.cookie(roster.maya), "7")).status).toBe(404);
    expect((await fetchFigure(roster.cookie(roster.maya), "x")).status).toBe(404);
  });

  it("never reaches a tester, who is not given the creator's test document at all", async () => {
    genai.script("# PK Brief\n\n## Exposure\n\n[[FIGURE F1]]\n\n[[PAGE BREAK]]\n\n## Two\n\nText.\n\n[[PAGE BREAK]]\n\n## Three\n\nText.");
    await generate();
    const seen = await (await readSkill(request("/api/skills/s1", "GET", roster.cookie(roster.sarah)), withParams({ skillId: "s1" }))).json();
    expect(seen.iterations).toEqual([]);
    const text = JSON.stringify(seen);
    expect(text).not.toContain("study.docx");
    expect(text).not.toContain("/api/skills/s1/files/f1");
  });
});
