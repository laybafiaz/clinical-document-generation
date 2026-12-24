import type { Request } from "@playwright/test";

export function isAbortedNextRequest(request: Pick<Request, "url" | "headers" | "failure">): boolean {
  const error = request.failure()?.errorText;
  if (error !== "net::ERR_ABORTED" && error !== "ERR_ABORTED") return false;
  const headers = request.headers();
  return (
    new URL(request.url()).searchParams.has("_rsc") ||
    headers["next-router-prefetch"] === "1" ||
    headers.purpose === "prefetch" ||
    headers["sec-purpose"] === "prefetch"
  );
}
