import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SkillTab } from "@/components/SkillTab";
import type { Skill } from "@/lib/types";

const skill: Skill = { id: "pqs", version: "1", title: "PQS", raw: "# PQS\n\n## 1. Identification", sections: [], owner: "maya@docforge.dev" };

describe("the Skill tab on a document", () => {
  it("shows the skill read-only, with no way to change it from the document", () => {
    const markup = renderToStaticMarkup(<SkillTab skill={skill} />);
    expect(markup).toMatch(/<textarea[^>]*readonly=""/i);
    expect(markup).toContain("## 1. Identification");
    expect(markup).not.toContain("Edit via instruction");
    expect(markup).not.toContain("Review Changes");
    expect(markup).not.toContain("<form");
    expect(markup).not.toContain("<button");
    expect(markup).toContain("use the Chat tab");
  });
});
