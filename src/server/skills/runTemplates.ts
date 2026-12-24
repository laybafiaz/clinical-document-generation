// Which template a test document follows (DF-457). A template stays a file on the skill, never part of its
// text: the run follows the one the author picks when there are several, or the only one there is.
import type { Deps } from "../deps";
import { HttpError } from "../errors";
import { fileText } from "../skill-sessions/sources";
import { sectionsOf } from "../skill-sessions/template";
import type { SkillFile, SkillRecord } from "../../shared/api/skills";
import { testerInputs } from "./generate";
import { creatorFiles, fileBytes } from "./workspace";

// The templates a run may follow: the creator's Output templates on the owner's run; on a tester's, only the SME
// test templates they uploaded themselves, since a tester's run never reads the creator's files (DF-12).
export function runTemplates(skill: SkillRecord, testerEmail = ""): SkillFile[] {
  if (testerEmail.trim()) return testerInputs(skill, testerEmail).filter((item) => item.kind === "test-template" && item.name);
  return creatorFiles(skill).filter((item) => item.kind === "template" && item.name);
}

// The template a run follows: the one named, which must be one of the run's, or the only one there is.
export function chosenTemplate(skill: SkillRecord, testerEmail: string, named: string): SkillFile | undefined {
  const templates = runTemplates(skill, testerEmail);
  const name = named.trim();
  if (!name) return templates.length === 1 ? templates[0] : undefined;
  const match = templates.find((item) => item.name === name);
  if (!match) throw new HttpError(422, "unknown_template", "That template is not one of this run's templates.", { template: name });
  return match;
}

// What the document agents are told of the run's template, inside the room the author's instructions leave: they
// take no template file, so its section headings travel as part of the instructions.
export async function templateGuidance(objects: Deps["objects"], skill: SkillRecord, template: SkillFile | undefined, room: number): Promise<string> {
  if (!template || room <= 0) return "";
  const data = await fileBytes(objects, skill.id, template);
  const headings = data ? sectionsOf(fileText(template.name, data)).map((section) => `${section.content} ${section.name}`.trim()) : [];
  const lead = `Follow the layout of the template "${template.name}".`;
  const kept: string[] = [];
  const withHeadings = () => `${lead} Its sections, in order: ${kept.join("; ")}.`;
  for (const heading of headings) {
    kept.push(heading);
    if (withHeadings().length > room) {
      kept.pop();
      break;
    }
  }
  const text = kept.length ? withHeadings() : lead;
  return text.length <= room ? text : "";
}
