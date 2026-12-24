// Demo mode: the offline demo model (server/genai/demo.ts), the passage-based document drafter
// (lib/adapters/mock.ts + lib/demoText.ts) and the choice between demo, API key and Vertex (server/genai/mode.ts).
import { afterEach, describe, expect, it } from "vitest";
import { MemoryDatabase } from "@/server/data/memory";
import { MemoryObjectStore } from "@/server/data/gcs";
import { makeDeps, setDeps } from "@/server/deps";
import { DemoGenAI, builderTurn, listedSections, skillSections, testDocument } from "@/server/genai/demo";
import { keyModel } from "@/server/genai/geminiKey";
import { aiMode } from "@/server/genai/mode";
import { mockAdapter } from "@/lib/adapters/mock";
import { bestPassages } from "@/lib/demoText";
import { sourcesFor } from "@/lib/sources";
import { POST as start } from "../../src/app/api/skill-sessions/route";
import { POST as sendMessage } from "../../src/app/api/skill-sessions/[sessionId]/messages/route";
import { testConfig } from "../support/env";
import { request, seedRoster, withParams } from "../support/skills";

afterEach(() => setDeps(undefined));

const sourcesOf = (content: string) => /\*\*Sources:\*\*\s*(.*)/.exec(content)?.[1];

describe("the demo Skill Builder through the chat API", () => {
  it("drafts a skill from a description, then adds and removes sections", async () => {
    const deps = makeDeps(testConfig(), new MemoryDatabase(), { objects: new MemoryObjectStore(), genai: new DemoGenAI() });
    const roster = await seedRoster(deps);
    setDeps(deps);
    const session = await (await start(request("/api/skill-sessions", "POST", roster.cookie(roster.maya), {}))).json();
    const post = async (text: string) => {
      const response = await sendMessage(
        request(`/api/skill-sessions/${session.session_id}/messages`, "POST", roster.cookie(roster.maya), { text, model: "gemini-3.8-flash" }),
        withParams({ sessionId: session.session_id }),
      );
      expect(response.status).toBe(200);
      return response.json();
    };

    const drafted = await post("Create a skill for a Clinical Study Report synopsis from the protocol and the study results.");
    expect(drafted.assistant_message).toContain(`I drafted "Clinical Study Report Synopsis"`);
    expect(drafted.skill.name).toBe("Clinical Study Report Synopsis");
    const sections = drafted.skill.sections.map((s: { name: string; content: string }) => [s.name, sourcesOf(s.content)]);
    expect(sections).toContainEqual(["Efficacy Results", "csr"]);
    expect(sections).toContainEqual(["Study Title and Design", "protocol"]);

    const added = await post("Add a section called Discussion");
    expect(added.skill.sections.map((s: { name: string }) => s.name)).toContain("Discussion");

    const removed = await post("Remove the Conclusions section");
    expect(removed.skill.sections.map((s: { name: string }) => s.name)).not.toContain("Conclusions");
  });

  it("uses the sections the colleague lists, each wired to a bundled source by its name", () => {
    expect(listedSections("Sections: Title, Efficacy Results, Safety and Conclusions")).toEqual(["Title", "Efficacy Results", "Safety", "Conclusions"]);
    expect(listedSections("The report has:\n1. Background\n2. Stability data\n")).toEqual(["Background", "Stability Data"]);
    const turn = builderTurn("A product quality summary. Sections: Stability, Regulatory History") as { sections: { name: string; content: string }[] };
    expect(turn.sections.map((s) => [s.name, sourcesOf(s.content)])).toEqual([
      ["Stability", "quality-review"],
      ["Regulatory History", "quality-review"],
    ]);
  });

  it("asks no extra pre-run questions and declines the calls that have offline fallbacks", async () => {
    const demo = new DemoGenAI();
    expect(JSON.parse(await demo.generate({ task: "preRun", model: "m", systemInstruction: "", contents: [], timeoutMs: 1 }))).toEqual({ declared: [], questions: [] });
    await expect(demo.generate({ task: "assistant", model: "m", systemInstruction: "", contents: [], timeoutMs: 1 })).rejects.toThrow(/demo mode/);
  });
});

describe("demo document drafting", () => {
  it("drafts a quality section from the matching passages of its source, cited", async () => {
    const payload = await mockAdapter.generate({
      section: {
        id: "regulatory-history",
        heading: "2. Regulatory History",
        expectation: "Summarize the submission history: original submission, any Complete Response action and its stated deficiency, the resubmission, and the current regulatory action.",
        sources: ["quality-review"],
        contentHash: "",
      },
      sourceExcerpts: sourcesFor(["quality-review"]).map((s) => ({ sourceId: s.id, text: s.text })),
      docTitle: "Product Quality Summary",
    });
    expect(payload.status).toBe("FILLED_CITED");
    expect(payload.contentMd).toContain("Complete Response");
    expect(payload.citations[0].sourceId).toBe("quality-review");
  });

  it("cites the page marker of the heading a passage sits under", () => {
    const [best] = bestPassages("objective response rate", sourcesFor(["csr"]).map((s) => ({ sourceId: s.id, text: s.text })), 1);
    expect(best.locator).toBe("csr p.19 §11.2");
  });

  it("writes a skill test document with every section of the skill, citing its sources", () => {
    const skill = "name: CSR Synopsis\n\n## 1. Efficacy Results {#efficacy}\n**Expectation:** Report the objective response rate.\n**Sources:** csr\n";
    expect(skillSections(skill)).toEqual([{ heading: "1. Efficacy Results", expectation: "Report the objective response rate.", sources: ["csr"] }]);
    const doc = testDocument({ task: "skillTest", model: "m", systemInstruction: skill, contents: [{ text: "Write the document." }], timeoutMs: 1 });
    expect(doc).toContain("## 1. Efficacy Results");
    expect(doc).toContain("> Source: csr p.19 §11.2");
  });
});

describe("the AI mode", () => {
  it("prefers a cloud project, then an API key, then the demo", () => {
    expect(aiMode("my-project", { GEMINI_API_KEY: "k" })).toBe("vertex");
    expect(aiMode("", { GEMINI_API_KEY: "k" })).toBe("key");
    expect(aiMode("", { GEMINI_API_KEY: "  " })).toBe("demo");
  });

  it("sends Gemini models as asked, Claude ids to the default Gemini model, and GEMINI_MODEL wins", () => {
    expect(keyModel("gemini-3.8-flash", {})).toBe("gemini-3.8-flash");
    expect(keyModel("claude-opus-4-8", {})).toBe("gemini-2.5-flash");
    expect(keyModel("gemini-3.8-flash", { GEMINI_MODEL: "gemini-2.0-flash" })).toBe("gemini-2.0-flash");
  });
});
