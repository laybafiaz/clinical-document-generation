import { describe, expect, it } from "vitest";
import { briefTitle, creatorBrief, derivedName, derivedPurpose, fillMissingDefinition, firstSentence } from "@/server/skills/drafts";
import { SkillRecord } from "@/shared/api/skills";

const skill = (over: Record<string, unknown> = {}) => SkillRecord.parse({ id: "untitled-skill-2", name: "Untitled skill 2", owner: "m@example.com", ...over });
const chat = [{ role: "assistant", text: "Hello! What should this skill do?", created_at: "" }, { role: "user", text: "Build a dose table skill from the USPI for SRD authors. It must keep units.", created_at: "" }];

describe("deriving a name and a purpose from the chat", () => {
  it("takes the first sentence, bounded", () => {
    expect(firstSentence("  Build a   dose table skill. It must keep units.")).toBe("Build a dose table skill.");
    expect(firstSentence("No terminator here")).toBe("No terminator here");
    expect(firstSentence("x".repeat(300))).toBe(`${"x".repeat(239)}…`);
    expect(firstSentence("Mr. Smith arrived. Then left.")).toBe("Mr.");
  });
  it("uses the first user line of at least five words as the brief", () => {
    expect(creatorBrief(chat)).toBe("Build a dose table skill from the USPI for SRD authors. It must keep units.");
    expect(creatorBrief([{ role: "user", text: "too short", created_at: "" }])).toBe("");
  });
  it("derives the purpose from the brief, the instructions, the document type, the sections, or the name", () => {
    expect(derivedPurpose(skill(), chat)).toBe("Build a dose table skill from the USPI for SRD authors.");
    expect(derivedPurpose(skill({ instructions: "Keep the table. Always." }), [])).toBe("Keep the table.");
    expect(derivedPurpose(skill({ document_type: " SRD " }), [])).toBe("Creates SRD documents.");
    expect(derivedPurpose(skill({ sections: [{ name: "A", title: "Intro" }, { name: "B", title: "Body" }] }), [])).toBe("Builds a document with these sections: Intro, Body.");
    expect(derivedPurpose(skill({ name: "Dose" }), [])).toBe("Creates documents for Dose.");
  });
  it("titles a brief with at most six words, stopping at a connective after two", () => {
    expect(briefTitle("Build a dose table skill from the USPI for SRD authors.")).toBe("Build a dose table skill");
    expect(briefTitle("Summaries for SRDs")).toBe("Summaries for SRDs");
  });
  it("derives a unique name and fills only what is missing", () => {
    const taken = (name: string) => name === "Build a dose table skill";
    expect(derivedName(skill(), chat, taken)).toBe("Build a dose table skill 2");
    expect(derivedName(skill({ document_type: "SRD section" }), chat, () => false)).toBe("SRD section");
    const filled = fillMissingDefinition(skill({ description: "Keep." }), chat, () => false);
    expect(filled).toMatchObject({ name: "Build a dose table skill", description: "Keep." });
    expect(fillMissingDefinition(skill({ name: "Named" }), chat, () => false).name).toBe("Named");
  });
});
