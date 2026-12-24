import { HttpError } from "@/server/errors";
import { attachment, handle } from "@/server/http";
import { sessionTranscript } from "@/server/skill-sessions/transcript";
import { TRANSCRIPT_FORMATS, type TranscriptFormat } from "@/shared/api/sessions";

// The Builder conversation as a file (server/skill-sessions/transcript.ts): Markdown by default, JSON or Word. The
// session's owner, or a Business Administrator reviewing the skill in Admin Review.
//
// Logs request id, principal, skill id, format and message count - never the conversation.
export const GET = handle({ auth: "required" }, async ({ principal, params, url, deps, requestId }) => {
  const format = (url.searchParams.get("format") ?? "md") as TranscriptFormat;
  if (!TRANSCRIPT_FORMATS.includes(format)) throw new HttpError(400, "unsupported_format", "Choose format=md, json or docx.");
  const file = await sessionTranscript(deps, principal.user, params.sessionId, format);
  console.log(JSON.stringify({ at: new Date().toISOString(), requestId, principal: principal.user.email, skillId: file.skillId, format, messages: file.messages }));
  const response = attachment(file.data, file.fileName);
  response.headers.set("Content-Type", file.contentType);
  response.headers.set("Content-Length", String(file.data.byteLength));
  return response;
});
