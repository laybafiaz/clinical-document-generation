// One error type for everything a route can refuse. `code` is stable and
// machine-readable (snake_case); `message` is for people. `clearCookie` asks
// handle() to expire the session cookie alongside the error (dead sessions).
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    public readonly clearCookie = false,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const WRITE_CONFLICT = "write_conflict";
export const SKILL_WRITE_CONFLICT = "Another change to this skill was saved first. Try again.";
export const DOCUMENT_WRITE_CONFLICT = "Another change to this document was saved first. Try again.";
