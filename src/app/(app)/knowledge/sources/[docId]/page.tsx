import { Suspense } from "react";
import { SourceDocument } from "@/components/knowledge/sources/SourceDocument";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page({ params }: { params: Promise<{ docId: string }> }) {
  await knowledgePrincipal("knowledge");
  const { docId } = await params;
  return (
    <Suspense fallback={<p role="status">Loading source…</p>}>
      <SourceDocument docId={docId} />
    </Suspense>
  );
}
