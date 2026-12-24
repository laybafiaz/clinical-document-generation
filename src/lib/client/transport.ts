// Error bodies from the web app's routes, parsed for the browser client.
export interface ParsedError {
  message: string;
  code: string | null;
  field: string | null;
  existingName: string | null;
  missingFields: string[];
}

// The web app answers `{ error: { code, message, details } }` (src/server/http.ts).
export function errorFromBody(body: unknown, status: number): ParsedError {
  const parsed: ParsedError = { message: `Request failed (${status})`, code: null, field: null, existingName: null, missingFields: [] };
  if (!body || typeof body !== "object") return parsed;
  const record = body as Record<string, unknown>;
  const envelope = record.error;
  if (envelope && typeof envelope === "object") {
    const error = envelope as Record<string, unknown>;
    if (typeof error.message === "string") parsed.message = error.message;
    if (typeof error.code === "string") parsed.code = error.code;
    if (Array.isArray(error.details)) {
      const first = error.details.find((d) => d && typeof d === "object" && typeof (d as { path?: unknown }).path === "string") as Record<string, unknown> | undefined;
      if (first) {
        parsed.field = first.path as string;
        if (typeof first.existing_name === "string") parsed.existingName = first.existing_name;
        if (Array.isArray(first.missing_fields)) parsed.missingFields = first.missing_fields.filter((item): item is string => typeof item === "string");
      }
    }
  }
  return parsed;
}
