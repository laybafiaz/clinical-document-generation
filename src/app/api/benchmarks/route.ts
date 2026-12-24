import { HttpError } from "@/server/errors";
import { handle, json } from "@/server/http";
import { BenchmarkFilters } from "@/shared/api/benchmarks";
export const GET = handle({ auth: "required", permission: "benchmark.read" }, async ({ deps, request }) => {
  const filters = BenchmarkFilters.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!filters.success) throw new HttpError(400, "invalid_filters", "Invalid benchmark filters.");
  return json(await deps.benchmarks.read(filters.data), { headers: { "Cache-Control": "private,no-store" } });
});
