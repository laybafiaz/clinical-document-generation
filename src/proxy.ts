import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { gate, type GateDecision } from "@/server/auth/gate";
import { getDeps } from "@/server/deps";

// Server-side gate. Runs before any page or route handler renders, so an
// unauthenticated request never receives protected HTML or data, regardless
// of what the client-side <AuthGate> does afterwards. The decision itself
// lives in src/server/auth/gate.ts (and is tested there); this file turns it
// into a NextResponse and answers 503 when the decision cannot be made
// (configuration error, data store unavailable) instead of a bare 500.
const HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const UNAVAILABLE = "DocGen is temporarily unavailable. Try again in a moment.";

export default async function proxy(request: NextRequest) {
  let decision: GateDecision;
  try {
    decision = await gate(getDeps(), request);
  } catch (error) {
    return unavailable(request, error);
  }
  if (decision.kind === "next") return NextResponse.next();
  // Decide the status before page streaming starts; APIs retain JSON errors.
  if (decision.kind === "json" && decision.status === 403 && !new URL(request.url).pathname.startsWith("/api/"))
    return NextResponse.rewrite(new URL("/not-allowed", request.url), { status: 403, headers: HEADERS });
  const response =
    decision.kind === "redirect"
      ? NextResponse.redirect(decision.location)
      : NextResponse.json(decision.body, { status: decision.status, headers: HEADERS });
  if (decision.setCookie) response.headers.append("set-cookie", decision.setCookie);
  return response;
}

function unavailable(request: NextRequest, error: unknown): NextResponse {
  const requestId = request.headers.get("x-request-id")?.slice(0, 128) || randomUUID();
  const { pathname } = new URL(request.url);
  console.error(
    JSON.stringify({
      at: new Date().toISOString(),
      requestId,
      method: request.method,
      path: pathname,
      status: 503,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );
  const headers = { ...HEADERS, "X-Request-Id": requestId, "Retry-After": "10" };
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: { code: "unavailable", message: UNAVAILABLE } }, { status: 503, headers });
  }
  return new NextResponse(UNAVAILABLE, {
    status: 503,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}

export const config = {
  // Skip files with an extension so /public assets (the logo) are served
  // instead of falling through to the app router and 404ing.
  matcher: [
    "/api/knowledge/assets/:path*",
    "/((?!_next/static|_next/image|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff2?)$).*)",
  ],
};
