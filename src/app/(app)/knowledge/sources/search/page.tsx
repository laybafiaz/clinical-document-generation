import { Suspense } from "react";
import { SearchResults } from "@/components/knowledge/sources/SearchResults";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page() {
  await knowledgePrincipal("knowledge");
  return (
    <Suspense fallback={<p role="status">Loading search…</p>}>
      <SearchResults />
    </Suspense>
  );
}
