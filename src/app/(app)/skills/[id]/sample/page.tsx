"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import WorkspaceShell from "@/components/WorkspaceShell";

function SampleDocument() {
  const docId = useSearchParams().get("doc") ?? undefined;
  return <WorkspaceShell initialDocId={docId} autogenerate />;
}

export default function SkillSamplePage() {
  return (
    <Suspense>
      <SampleDocument />
    </Suspense>
  );
}
