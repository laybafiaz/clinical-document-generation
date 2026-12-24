import { Suspense } from "react";
import { BenchmarksView } from "@/components/benchmarks/BenchmarksView";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page() {
  await knowledgePrincipal("knowledge-benchmarks");
  return (
    <Suspense fallback={<p role="status">Loading benchmark results…</p>}>
      <BenchmarksView />
    </Suspense>
  );
}
