// One of the creator's files uploaded from the Skill Studio chat, with its progress: XMLHttpRequest, as
// documentFiles.ts does, because fetch cannot report upload progress.

import { authHeaders, UNAUTHENTICATED_EVENT, type SkillDetail } from "./backend";
import { UploadError } from "./documentFiles";
import { errorFromBody } from "./transport";

export interface SkillUploadOptions {
  kind: string;
  stage: string;
  onConflict?: "cancel" | "replace" | "keep";
  // The creator picked the kind themselves (server/skills/files.ts kindChosen).
  kindChosen?: boolean;
  // The share of the file sent so far, from 0 to 1.
  onProgress?: (fraction: number) => void;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Resolves with the skill once the file is stored; rejects with an UploadError carrying the server's refusal code
// (file_exists, unsupported_file_type, file_too_large, ...) and message.
export function uploadSkillFileWithProgress(
  skillId: string,
  file: File,
  options: SkillUploadOptions,
  makeRequest: () => XMLHttpRequest = () => new XMLHttpRequest(),
): Promise<SkillDetail> {
  return new Promise((resolve, reject) => {
    const xhr = makeRequest();
    xhr.open("POST", `/api/skills/${encodeURIComponent(skillId)}/files`);
    xhr.setRequestHeader("Accept", "application/json");
    for (const [name, value] of Object.entries(authHeaders())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) options.onProgress?.(Math.min(1, event.loaded / event.total));
    };
    xhr.onload = () => {
      const body = parseJson(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300 && body && typeof body === "object") {
        options.onProgress?.(1);
        resolve(body as SkillDetail);
        return;
      }
      if (xhr.status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));
      const parsed = errorFromBody(body, xhr.status);
      reject(new UploadError(parsed.message, xhr.status, parsed.code, parsed.existingName));
    };
    xhr.onerror = () => reject(new UploadError("The upload failed. Check your connection and try again.", 0, "network_error"));
    xhr.onabort = () => reject(new UploadError("The upload was cancelled.", 0, "aborted"));

    const form = new FormData();
    form.append("file", file, file.name);
    form.append("kind", options.kind);
    form.append("stage", options.stage);
    form.append("on_conflict", options.onConflict ?? "cancel");
    if (options.kindChosen) form.append("kind_chosen", "1");
    xhr.send(form);
  });
}
