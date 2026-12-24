import { HttpError } from "@/server/errors";
import { attachment, handle } from "@/server/http";
import { exportTestDocument } from "@/server/render/templateExport";
import { SKILL_EXPORT_REPORT_HEADER } from "@/shared/api/skills";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// A test document written into the skill's own Word template (server/render/templateExport.ts), to the people who
// may read that document. 409 no_template when the skill has no Word template: the browser builds the file then.
// What matched is reported in the X-Template-Export header (shared/api/skills.ts SkillTemplateExportReport). Never
// logs the document or the template.
export const GET = handle({ auth: "required" }, async ({ principal, params, url, deps }) => {
  const format = url.searchParams.get("format") ?? "docx";
  if (format !== "docx") throw new HttpError(400, "unsupported_format", "Only Word (format=docx) is available.");
  const exported = await exportTestDocument(deps, principal.user, params.skillId, params.iterationId);
  const response = attachment(exported.data, exported.fileName);
  response.headers.set("Content-Type", DOCX);
  response.headers.set("Content-Length", String(exported.data.byteLength));
  response.headers.set(SKILL_EXPORT_REPORT_HEADER, encodeURIComponent(JSON.stringify(exported.report)));
  return response;
});
