// Per-skill write exclusion: SkillsStore.append computes
// `version = current + 1` with no conflict check, so two concurrent writers
// to the same skill can read the same "current" and the last one wins.
// postSessionMessage (around loading the skill and the turn) and
// runIteration (around its own load) both take the skill's lock from
// src/server/locks.ts; a second writer is refused at once with 409
// skill_busy rather than queued.
import { describe, expect, it, vi } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps } from "@/server/deps";
import { MemoryGenAI, type GenerateRequest } from "@/server/genai/vertex";
import { withSkillLock } from "@/server/locks";
import { postSessionMessage, startSkillSession } from "@/server/skill-sessions/api";
import { openNewSkillVersion, runIteration, persistSkill, updateSkill, uploadSkillFile } from "@/server/skills/service";
import { DEFAULT_DOCUMENT_MODEL } from "@/server/genai/models";
import { SkillChatRequest } from "@/shared/api/chat";
import { SkillIterationRequest } from "@/shared/api/skills";
import { testConfig } from "../support/env";
import type { User } from "@/server/users/store";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// One macrotask: the in-memory stores never use timers, so this drains every
// microtask chain that is not blocked on a pending gate.
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const DOC = "# Title\n\nBody.\n\n[[PAGE BREAK]]\n\n## Two\n\nBody.\n\n[[PAGE BREAK]]\n\n## Three\n\nBody.";
const BUSY = { status: 409, code: "skill_busy", message: "Another change to this skill is still running. Try again when it finishes." };

const MAYA: User = { email: "maya.patel@example.com", name: "Maya Patel", persona: "skills-creator", role: "Skills Creator", initials: "MP", status: "active", sub: "" };

function makeTestDeps() {
  const objects = new MemoryObjectStore();
  const genai = new MemoryGenAI();
  const db = new MemoryDatabase();
  const deps = makeDeps(testConfig(), db, { objects, genai, now: () => new Date("2026-10-02T00:00:00.000Z") });
  return { deps, objects, genai, db };
}

const chat = (text: string) => SkillChatRequest.parse({ text, model: "gemini-2.5-flash" });

function iterationBody(overrides: Partial<SkillIterationRequest> = {}): SkillIterationRequest {
  return SkillIterationRequest.parse({ model: DEFAULT_DOCUMENT_MODEL, ...overrides });
}

// Answers whichever call reaches the model: the chat turn asks for JSON, the
// test document does not.
const reply = (request: GenerateRequest) => (request.responseJsonSchema ? JSON.stringify({ assistant_message: "ok" }) : DOC);

describe("per-skill write exclusion", () => {
  it("refuses a second chat turn on the same skill while one runs; the first completes and exactly one user line is stored", async () => {
    const { deps, genai, db } = makeTestDeps();
    const { session, skill } = await startSkillSession(deps, MAYA);
    const gate = deferred<string>();
    genai.script(() => gate.promise);

    const first = postSessionMessage(deps, MAYA, session.id, chat("first message"));
    await tick(); // the first turn holds the lock and waits on the model
    await expect(postSessionMessage(deps, MAYA, session.id, chat("second message"))).rejects.toMatchObject(BUSY);

    gate.resolve(JSON.stringify({ assistant_message: "first reply" }));
    await first;

    const messages = await deps.skills.messages(skill.id);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual(["first message"]);
    expect(genai.requests).toHaveLength(1);
    expect((db.rows.get("skill_versions") ?? []).map((row) => row.version)).toEqual([1, 2, 3]);
  });

  it("refuses a test document while a chat turn on the same skill runs", async () => {
    const { deps, genai } = makeTestDeps();
    const { session, skill } = await startSkillSession(deps, MAYA);
    const gate = deferred<string>();
    genai.script(() => gate.promise); // the chat turn's model call, blocked

    const turn = postSessionMessage(deps, MAYA, session.id, chat("please draft"));
    await tick();
    await expect(runIteration(deps, MAYA, skill.id, iterationBody())).rejects.toMatchObject(BUSY);
    expect(genai.requests).toHaveLength(1); // the document model was never called

    gate.resolve(JSON.stringify({ assistant_message: "ok" }));
    await turn;
    expect((await deps.skills.get(skill.id))!.iterations).toHaveLength(0);
  });

  it("refuses a chat turn while a test document on the same skill runs, and the stored skill keeps the test document", async () => {
    // The re-review's reproduction: a turn that waited behind an iteration
    // with a copy of the skill read before the lock persisted that copy, and
    // the iteration disappeared.
    const { deps, genai } = makeTestDeps();
    const { session, skill } = await startSkillSession(deps, MAYA);
    const gate = deferred<string>();
    genai.script(() => gate.promise); // the iteration's document call, blocked while it holds the lock

    const iterating = runIteration(deps, MAYA, skill.id, iterationBody());
    await tick();
    await expect(postSessionMessage(deps, MAYA, session.id, chat("hello"))).rejects.toMatchObject(BUSY);
    gate.resolve(DOC);

    expect((await iterating).iterations).toHaveLength(1);
    expect((await deps.skills.get(skill.id))!.iterations).toHaveLength(1);
    expect(await deps.skills.messages(skill.id)).toEqual([]); // the refused turn stored nothing
  });

  it("reads the skill inside the lock: a test document started while the turn is still reading the skill is refused, not lost", async () => {
    // Were the turn to read the skill before taking the lock, the iteration
    // would take the lock first and finish, and the turn would then persist
    // the copy it read before the iteration existed.
    const { deps, genai } = makeTestDeps();
    const { session, skill } = await startSkillSession(deps, MAYA);
    const reading = deferred<void>();
    const release = deferred<void>();
    const getCurrent = deps.skills.getCurrent.bind(deps.skills);
    vi.spyOn(deps.skills, "getCurrent").mockImplementationOnce(async (id: string) => {
      const copy = await getCurrent(id);
      reading.resolve();
      await release.promise;
      return copy;
    });
    genai.script(reply);
    genai.script(reply);

    const turn = postSessionMessage(deps, MAYA, session.id, chat("hello"));
    await reading.promise;
    const iteration = await runIteration(deps, MAYA, skill.id, iterationBody()).catch((error: unknown) => error);
    release.resolve();
    await turn;

    expect(iteration).toMatchObject(BUSY);
    const stored = (await deps.skills.get(skill.id))!;
    expect(stored.iterations).toHaveLength(0);
    expect((await deps.skills.messages(skill.id)).map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("does not make different skills refuse each other", async () => {
    const { deps, genai } = makeTestDeps();
    const blocked = await startSkillSession(deps, MAYA);
    const free = await startSkillSession(deps, MAYA);
    const gate = deferred<string>();
    genai.script(() => gate.promise); // the first skill's turn, blocked
    genai.script(DOC); // the second skill's iteration
    genai.script(JSON.stringify({ assistant_message: "ok" })); // the second skill's turn

    const turn = postSessionMessage(deps, MAYA, blocked.session.id, chat("please draft"));
    await tick();
    expect((await runIteration(deps, MAYA, free.skill.id, iterationBody())).iterations).toHaveLength(1);
    expect((await postSessionMessage(deps, MAYA, free.session.id, chat("hello"))).skill_id).toBe(free.skill.id);

    gate.resolve(JSON.stringify({ assistant_message: "ok" }));
    expect((await turn).skill_id).toBe(blocked.skill.id);
  });

  it("refuses Start new version while another change to the same skill runs", async () => {
    const { deps } = makeTestDeps();
    const { skill } = await startSkillSession(deps, MAYA);
    await deps.skills.append({ ...(await deps.skills.get(skill.id))!, status: "published", version: "1.0" }, [], { writeKind: "status_change", createdBy: MAYA.email });
    let release!: () => void;
    const holding = withSkillLock(skill.id, () => new Promise<void>((resolve) => (release = resolve)));
    await expect(openNewSkillVersion(deps, MAYA, skill.id)).rejects.toMatchObject(BUSY);
    release();
    await holding;
    const opened = await openNewSkillVersion(deps, MAYA, skill.id);
    expect(opened).toMatchObject({ status: "draft", version: "1.1" });
  });

  it("refuses a PATCH while another change to the same skill runs", async () => {
    const { deps } = makeTestDeps();
    const { skill } = await startSkillSession(deps, MAYA);
    let release!: () => void;
    const holding = withSkillLock(skill.id, () => new Promise<void>((resolve) => (release = resolve)));
    await expect(updateSkill(deps, MAYA, skill.id, { description: "Updated purpose" })).rejects.toMatchObject(BUSY);
    release();
    await holding;
    const updated = await updateSkill(deps, MAYA, skill.id, { description: "Updated purpose" });
    expect(updated).toMatchObject({ description: "Updated purpose", version: "0.2" });
  });
  it("never writes one object path twice for two simultaneous uploads of the same name", async () => {
    const { deps, objects } = makeTestDeps();
    const { skill } = await startSkillSession(deps, MAYA);
    const form = (text: string) => {
      const data = new FormData();
      data.set("file", new File([text], "Protocol.pdf"));
      data.set("kind", "reference");
      data.set("on_conflict", "keep");
      return data;
    };
    const writes: string[] = [];
    const write = objects.writeBytes.bind(objects);
    objects.writeBytes = async (path, bytes, type) => { writes.push(path); return write(path, bytes, type); };
    const results = await Promise.allSettled([uploadSkillFile(deps, MAYA, skill.id, form("one")), uploadSkillFile(deps, MAYA, skill.id, form("two"))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: BUSY });
    expect(new Set(writes).size).toBe(writes.length);
    expect((await deps.skills.get(skill.id))?.files).toHaveLength(1);
  });
  it("lets an owner who is also listed as a tester replace another tester's same-named file", async () => {
    const { deps } = makeTestDeps();
    const { skill } = await startSkillSession(deps, MAYA);
    const ALEX: User = { ...MAYA, email: "alex.kim@example.com", name: "Alex Kim" };
    const withTesters = { ...(await deps.skills.get(skill.id))!, testers: [MAYA, ALEX].map((u) => ({ email: u.email, name: u.name, status: "invited", verdict: "" })) };
    await persistSkill(deps, withTesters, { writeKind: "file_upload", actor: MAYA.email });
    const form = (text: string, conflict: string) => {
      const data = new FormData();
      data.set("file", new File([text], "Protocol.pdf"));
      data.set("kind", "test-input");
      data.set("on_conflict", conflict);
      return data;
    };
    await uploadSkillFile(deps, ALEX, skill.id, form("alex", "cancel"));
    await expect(uploadSkillFile(deps, ALEX, skill.id, form("again", "cancel"))).rejects.toMatchObject({ code: "file_exists" });
    const next = await uploadSkillFile(deps, MAYA, skill.id, form("maya", "replace"));
    expect(next.files).toHaveLength(1);
    expect(next.files[0]).toMatchObject({ name: "Protocol.pdf", uploaded_by: MAYA.email });
  });
});
