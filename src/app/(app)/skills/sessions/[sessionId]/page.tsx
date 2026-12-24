"use client";

import { useParams } from "next/navigation";
import { SkillCreateStudio } from "@/components/SkillCreateStudio";

export default function SkillSessionPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  return <SkillCreateStudio sessionId={sessionId} />;
}
