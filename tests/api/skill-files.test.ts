import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, setDeps, type Deps } from "@/server/deps";
import { SkillRecord } from "@/shared/api/skills";
import { POST as upload } from "../../src/app/api/skills/[skillId]/files/route";
import { DELETE as remove, GET as download, PATCH as patch } from "../../src/app/api/skills/[skillId]/files/[fileId]/route";
import { applyFileRoles } from "@/server/skill-sessions/sources";
import { notTemplateNote } from "@/lib/intake";
import { testConfig } from "../support/env";
import { ORIGIN, request, seedRoster, withParams } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
beforeEach(async () => {
  deps = makeDeps(testConfig(), new MemoryDatabase());
  roster = await seedRoster(deps);
  await deps.skills.append(SkillRecord.parse({ id: "s1", name: "S1", owner: roster.maya.email, status: "mvp-review", testers: [{ email: roster.sarah.email, name: "Sarah Chen" }] }), [], { writeKind: "manual_save", createdBy: "" });
  setDeps(deps);
});
afterEach(() => setDeps(undefined));

function send(cookie: string, name: string, fields: Record<string, string> = {}, bytes: Uint8Array<ArrayBuffer> = new Uint8Array([1, 2, 3])) {
  const form = new FormData();
  form.set("file", new File([bytes], name, { type: "application/octet-stream" }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return upload(new Request(`${ORIGIN}/api/skills/s1/files`, { method: "POST", headers: { cookie, origin: ORIGIN }, body: form }), withParams({ skillId: "s1" }));
}
const get = (fileId: string, cookie: string) => download(request(`/api/skills/s1/files/${fileId}`, "GET", cookie), withParams({ skillId: "s1", fileId }));
const setKind = (fileId: string, cookie: string, body: unknown) => patch(request(`/api/skills/s1/files/${fileId}`, "PATCH", cookie, body), withParams({ skillId: "s1", fileId }));
const del = (fileId: string, cookie: string) => remove(request(`/api/skills/s1/files/${fileId}`, "DELETE", cookie), withParams({ skillId: "s1", fileId }));

describe("a workbook and the template role, through the files routes", () => {
  const NOTE = notTemplateNote("Batches.xlsx");

  it("refuses the role selector's template for a workbook with why, and keeps its role", async () => {
    const detail = await (await send(roster.cookie(roster.maya), "Batches.xlsx", { kind: "reference" })).json();
    const fileId = detail.files[0].id as string;
    const before = (deps.db as MemoryDatabase).rows.get("skill_versions")!.length;
    const refused = await setKind(fileId, roster.cookie(roster.maya), { kind: "template" });
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toMatchObject({ code: "file_kind_not_allowed", message: NOTE });
    expect((await deps.skills.get("s1"))!.files[0].kind).toBe("reference");
    expect((deps.db as MemoryDatabase).rows.get("skill_versions")!.length).toBe(before);
    expect((await setKind(fileId, roster.cookie(roster.maya), { kind: "training" })).status).toBe(200);
  });

  it("refuses an upload of a workbook as the template, or a tester's template, with why", async () => {
    const owner = await send(roster.cookie(roster.maya), "Batches.xlsx", { kind: "template" });
    expect([owner.status, (await owner.json()).error]).toMatchObject([422, { code: "file_kind_not_allowed", message: NOTE }]);
    const tester = await send(roster.cookie(roster.sarah), "Batches.xlsx", { kind: "test-template" });
    expect([tester.status, (await tester.json()).error]).toMatchObject([422, { code: "file_kind_not_allowed", message: NOTE }]);
    expect((await deps.skills.get("s1"))!.files).toEqual([]);
  });
});

describe("skill files routes", () => {
  it("lets the owner upload, writes a file_upload row, and returns the detail", async () => {
    const response = await send(roster.cookie(roster.maya), "uspi.pdf", { kind: "reference" });
    expect(response.status).toBe(200);
    const detail = await response.json();
    expect(detail.files[0]).toMatchObject({ name: "uspi.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 3 });
    expect((deps.db as MemoryDatabase).rows.get("skill_versions")!.at(-1)).toMatchObject({ write_kind: "file_upload", created_by: roster.maya.email });
    expect((deps.db as MemoryDatabase).rows.get("skill_versions")!.at(-1)!.skill_files).toHaveLength(1);
    expect((await send(roster.cookie(roster.maya), "uspi.pdf")).status).toBe(409);
    expect((await send(roster.cookie(roster.maya), "x.exe")).status).toBe(415);
    const noFile = await upload(new Request(`${ORIGIN}/api/skills/s1/files`, { method: "POST", headers: { cookie: roster.cookie(roster.maya), origin: ORIGIN }, body: new FormData() }), withParams({ skillId: "s1" }));
    expect(noFile.status).toBe(422);
  });
  it("lets a tester upload test material at stage testing, but nothing else", async () => {
    const result = await send(roster.cookie(roster.sarah), "result.md", { kind: "test-result", stage: "creation" });
    expect((await result.json()).files[0]).toMatchObject({ kind: "test-result", stage: "testing", uploaded_by: roster.sarah.email });
    const mine = await send(roster.cookie(roster.sarah), "input.md", { kind: "test-input" });
    expect((await mine.json()).files.map((f: { name: string }) => f.name)).toEqual(["result.md", "input.md"]); // the tester view shows testing files
    const refused = await send(roster.cookie(roster.sarah), "sneaky.md", { kind: "reference" });
    expect([refused.status, (await refused.json()).error.message]).toEqual([403, "Only the skill owner can change this skill."]);
    expect((await send(roster.cookie(roster.sam), "x.md", { kind: "test-result" })).status).toBe(403); // not a tester
  });
  it("tells a tester why a file was refused: its type, or a size over 25 MB", async () => {
    const zip = await send(roster.cookie(roster.sarah), "report.zip", { kind: "test-result" });
    expect([zip.status, (await zip.json()).error.code]).toEqual([415, "unsupported_file_type"]);
    const big = await send(roster.cookie(roster.sarah), "big.pdf", { kind: "test-result" }, new Uint8Array(25 * 1024 * 1024 + 1));
    expect([big.status, (await big.json()).error]).toMatchObject([413, { code: "file_too_large", message: "A file can be at most 25 MB." }]);
  });
  it("serves bytes to those allowed, hides creator files from testers, and refuses others", async () => {
    const owner = await (await send(roster.cookie(roster.maya), "uspi.pdf")).json();
    const fileId = owner.files[0].id as string;
    const ok = await get(fileId, roster.cookie(roster.maya));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/octet-stream");
    expect(ok.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''uspi.pdf");
    expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await get(fileId, roster.cookie(roster.alex))).status).toBe(403); // administrators manage accounts, not skills: no view, so no download
    expect((await get(fileId, roster.cookie(roster.jordan))).status).toBe(200);
    expect((await get(fileId, roster.cookie(roster.sarah))).status).toBe(404); // a tester cannot see creator files
    const other = await get(fileId, roster.cookie(roster.sam));
    expect([other.status, (await other.json()).error.message]).toEqual([403, "Not allowed to view this file."]);
    expect((await get("nope", roster.cookie(roster.maya))).status).toBe(404);
    await deps.skills.append({ ...(await deps.skills.get("s1"))!, files: [{ id: "ghost", name: "gone.pdf", kind: "reference", stage: "creation", content_type: "pdf", size: 1, uploaded_by: "" }] }, [], { writeKind: "x", createdBy: "" });
    expect((await get("ghost", roster.cookie(roster.maya))).status).toBe(404); // listed but no object
  });
  it("shows a PDF in the browser with view=1, and still downloads a type the browser would not just show", async () => {
    const pdf = (await (await send(roster.cookie(roster.maya), "uspi.pdf")).json()).files[0].id as string;
    const view = (fileId: string) => download(request(`/api/skills/s1/files/${fileId}?view=1`, "GET", roster.cookie(roster.maya)), withParams({ skillId: "s1", fileId }));
    const shown = await view(pdf);
    expect([shown.status, shown.headers.get("content-type"), shown.headers.get("content-disposition")]).toEqual([200, "application/pdf", "inline; filename*=UTF-8''uspi.pdf"]);
    const sheet = (await (await send(roster.cookie(roster.maya), "data.csv")).json()).files.find((f: { name: string }) => f.name === "data.csv").id as string;
    expect((await view(sheet)).headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''data.csv");
    expect((await download(request(`/api/skills/s1/files/${pdf}?view=1`, "GET", roster.cookie(roster.sarah)), withParams({ skillId: "s1", fileId: pdf }))).status).toBe(404);
  });
  it("lets a tester remove only their own testing file and the owner remove anything not grounded", async () => {
    const creator = (await (await send(roster.cookie(roster.maya), "uspi.pdf")).json()).files[0].id as string;
    const result = (await (await send(roster.cookie(roster.sarah), "result.md", { kind: "test-result" })).json()).files.find((f: { name: string }) => f.name === "result.md").id as string;
    expect((await del(creator, roster.cookie(roster.sarah))).status).toBe(403);
    expect((await del("nope", roster.cookie(roster.sarah))).status).toBe(403); // unknown id: the owner check runs first for non-owners
    expect((await del("nope", roster.cookie(roster.maya))).status).toBe(404);
    expect((await (await del(result, roster.cookie(roster.sarah))).json()).files).toEqual([]);
    const removed = await del(creator, roster.cookie(roster.maya));
    expect((await removed.json()).files).toEqual([]);
    expect((deps.db as MemoryDatabase).rows.get("skill_versions")!.at(-1)).toMatchObject({ write_kind: "file_remove", created_by: roster.maya.email });
    expect(await deps.objects.exists("skills/s1/documents/uspi.pdf")).toBe(false);
  });
});

describe("changing a file's role", () => {
  const lastWrite = () => (deps.db as MemoryDatabase).rows.get("skill_versions")!.at(-1);
  async function ownerFile() {
    return (await (await send(roster.cookie(roster.maya), "uspi.pdf")).json()).files[0].id as string;
  }

  it("lets the owner change a creator file's role, moving its stage and keeping the version", async () => {
    const fileId = await ownerFile();
    const version = (await deps.skills.get("s1"))!.version;
    const response = await setKind(fileId, roster.cookie(roster.maya), { kind: "training" });
    expect(response.status).toBe(200);
    expect((await response.json()).files[0]).toMatchObject({ id: fileId, kind: "training", stage: "training" });
    expect(lastWrite()).toMatchObject({ write_kind: "file_kind", created_by: roster.maya.email });
    expect((await deps.skills.get("s1"))!.version).toBe(version);
    const asTemplate = await (await setKind(fileId, roster.cookie(roster.maya), { kind: "template" })).json();
    expect(asTemplate.intake.items.find((item: { id: string }) => item.id === "template")).toMatchObject({ status: "satisfied", source: "file" }); // the intake state follows the file roles
    await setKind(fileId, roster.cookie(roster.maya), { kind: "training" });
    const same = await setKind(fileId, roster.cookie(roster.maya), { kind: "training", stage: "training" });
    expect((await same.json()).files[0].kind).toBe("training");
  });

  it("marks a role the creator chose, at upload (kind_chosen) or by changing it, so the chat's guesses leave it alone unless they name the file", async () => {
    const uploaded = await (await send(roster.cookie(roster.maya), "notes.pdf", { kind: "reference", kind_chosen: "1" })).json();
    expect(uploaded.files[0]).toMatchObject({ kind: "reference", stage: "creation", kind_chosen: true });
    const guessed = (await (await send(roster.cookie(roster.maya), "other.pdf")).json()).files.find((f: { name: string }) => f.name === "other.pdf");
    expect(guessed.kind_chosen).toBeUndefined();
    const changed = await (await setKind(guessed.id, roster.cookie(roster.maya), { kind: "training" })).json();
    expect(changed.files.find((f: { id: string }) => f.id === guessed.id)).toMatchObject({ kind: "training", stage: "training", kind_chosen: true });

    const skill = SkillRecord.parse({
      id: "s2", name: "S2", owner: roster.maya.email,
      files: [
        { id: "a", name: "template notes.pdf", kind: "reference", stage: "creation", uploaded_by: roster.maya.email, kind_chosen: true },
        { id: "b", name: "other template.docx", kind: "reference", stage: "creation", uploaded_by: roster.maya.email },
      ],
    });
    applyFileRoles(skill, "Here are my files.");
    expect(skill.files.map((file) => file.kind)).toEqual(["reference", "template"]);
    applyFileRoles(skill, "template notes.pdf is the template.");
    expect(skill.files[0].kind).toBe("template");
  });

  it("refuses an unknown role, a stage that does not fit, a tester role on a creator file and an unknown file", async () => {
    const fileId = await ownerFile();
    expect((await setKind(fileId, roster.cookie(roster.maya), { kind: "banner" })).status).toBe(422);
    const stage = await setKind(fileId, roster.cookie(roster.maya), { kind: "template", stage: "training" });
    expect([stage.status, (await stage.json()).error.code]).toEqual([422, "file_stage_mismatch"]);
    const tester = await setKind(fileId, roster.cookie(roster.maya), { kind: "test-input" });
    expect([tester.status, (await tester.json()).error.code]).toEqual([422, "file_kind_not_allowed"]);
    expect((await setKind("nope", roster.cookie(roster.maya), { kind: "template" })).status).toBe(404);
  });

  it("lets a tester change only their own test file, and only to a tester role", async () => {
    const creator = await ownerFile();
    const mine = (await (await send(roster.cookie(roster.sarah), "input.md", { kind: "test-input" })).json()).files.find((f: { name: string }) => f.name === "input.md").id as string;
    const changed = await setKind(mine, roster.cookie(roster.sarah), { kind: "test-template" });
    expect((await changed.json()).files[0]).toMatchObject({ id: mine, kind: "test-template", stage: "testing" });
    expect((await setKind(mine, roster.cookie(roster.sarah), { kind: "reference" })).status).toBe(422);
    expect((await setKind(creator, roster.cookie(roster.sarah), { kind: "test-input" })).status).toBe(403);
    expect((await setKind(mine, roster.cookie(roster.sam), { kind: "test-input" })).status).toBe(403);
    expect((await setKind(mine, roster.cookie(roster.maya), { kind: "reference" })).status).toBe(422); // the owner does not re-role a tester's file
  });

  it("is refused on a published skill, with needs_new_version", async () => {
    const fileId = await ownerFile();
    await deps.skills.append({ ...(await deps.skills.get("s1"))!, status: "published" }, [], { writeKind: "x", createdBy: "" });
    const response = await setKind(fileId, roster.cookie(roster.maya), { kind: "template" });
    expect([response.status, (await response.json()).error.code]).toEqual([409, "needs_new_version"]);
  });
});
