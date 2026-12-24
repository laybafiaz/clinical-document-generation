import { HttpError } from "@/server/errors";
import { handle } from "@/server/http";
import { galleryCsp } from "@/server/benchmarks/artifacts";
const get = handle({ auth: "required", permission: "benchmark.read" }, async ({ deps, params, request }) => {
  const path = params.path;
  let artifact;
  try {
    artifact = await deps.benchmarkArtifacts.read(
      String(params.runId),
      path,
      new URL(request.url).searchParams.get("view") === "1",
    );
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.warn("benchmark_artifact_unavailable");
    throw new HttpError(503, "artifact_unavailable", "Run artifacts are unavailable.");
  }
  return new Response(new Uint8Array(artifact.body), {
    headers: {
      "Content-Type": artifact.contentType,
      "Cache-Control": "private,no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...(artifact.contentType === "text/html"
        ? { "Content-Security-Policy": galleryCsp }
        : path === "report.md"
          ? { "Content-Disposition": "attachment; filename=report.md" }
          : {}),
    },
  });
});

export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string; path: string[] }> },
): Promise<Response> {
  const params = await context.params;
  return get(request, { params: Promise.resolve({ runId: params.runId, path: params.path.join("/") }) });
}
