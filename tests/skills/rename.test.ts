import { beforeEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { makeDeps, type Deps } from "@/server/deps";
import { commitReusableDraft } from "@/server/skills/service";
import { skillPrefix } from "@/server/skills/workspace";
import { SkillRecord } from "@/shared/api/skills";
import { testConfig } from "../support/env";
import { seedRoster } from "../support/skills";

let deps: Deps;
let roster: Awaited<ReturnType<typeof seedRoster>>;
const clock = 1_700_000_000_000;

beforeEach(async () => {
  const db = new MemoryDatabase();
  deps = makeDeps(testConfig(), db, { now: () => new Date(clock) });
  roster = await seedRoster(deps);
});

describe("renameSkillId (via commitReusableDraft)", () => {
  it("re-reads the moved chat on a retry after a crash between the move and the append, instead of overwriting it with an empty one", async () => {
    const oldId = "untitled-skill-1";
    const newId = "dose-table-review";
    const draft = SkillRecord.parse({
      id: oldId,
      name: "Dose Table Review",
      owner: roster.maya.email,
      status: "draft",
      description: "Build dose tables from the USPI.",
      skill_type: "orchestration",
    });
    const messages = [
      { role: "user", text: "Build a dose table skill from the USPI.", created_at: "Today 10:00" },
      { role: "assistant", text: "Here is a draft outline.", created_at: "Today 10:01" },
    ];
    await deps.skills.append(draft, messages, { writeKind: "manual_save", createdBy: roster.maya.email });
    expect(await deps.skills.messages(oldId)).toEqual(messages);

    // Simulate the crash window inside renameSkillId: the workspace has already
    // moved to the new prefix, but no new skill_versions row has been appended
    // yet (the DB row under oldId is still current).
    await deps.objects.movePrefix(skillPrefix(oldId), skillPrefix(newId));
    expect(await deps.skills.messages(oldId)).toEqual([]);
    expect(await deps.skills.messages(newId)).toEqual(messages);

    // The user retries the action (e.g. "assign testers"), which promotes the
    // draft again. commitReusableDraft reads messages from the old (now empty)
    // prefix and must not let that wipe the already-moved chat.
    const next = await commitReusableDraft(deps, draft, roster.maya);
    expect(next.id).toBe(newId);
    expect(await deps.skills.messages(newId)).toEqual(messages);
  });
});
