import { Suspense } from "react";
import { ReviewView } from "@/components/knowledge/ReviewView";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page() {
  await knowledgePrincipal("knowledge-review");
  return (
    <Suspense fallback={<p>Loading review…</p>}>
      <ReviewView />
    </Suspense>
  );
}
