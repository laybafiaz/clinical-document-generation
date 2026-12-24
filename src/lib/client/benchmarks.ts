import { BenchmarkDashboard, type BenchmarkFilters } from "@/shared/api/benchmarks";
export async function readBenchmarks(
  filters: Partial<BenchmarkFilters>,
  signal?: AbortSignal,
): Promise<BenchmarkDashboard> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== undefined) params.set(key, String(value));
  const response = await fetch(`/api/benchmarks?${params}`, { credentials: "same-origin", cache: "no-store", signal });
  if (!response.ok)
    throw new Error(
      response.status === 403 ? "Administrator access is required." : "Benchmark results could not be loaded.",
    );
  return BenchmarkDashboard.parse(await response.json());
}
