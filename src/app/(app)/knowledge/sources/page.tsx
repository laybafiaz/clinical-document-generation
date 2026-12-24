import { Suspense } from "react";
import { SourcesView } from "@/components/knowledge/sources/SourcesView";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page() {
  await knowledgePrincipal("knowledge");
  return (
    <Suspense fallback={<p role="status">Loading sources…</p>}>
      <SourcesView />
    </Suspense>
  );
}
