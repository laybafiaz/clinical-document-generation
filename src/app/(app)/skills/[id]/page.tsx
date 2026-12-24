"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { SkillCreateStudio } from "@/components/SkillCreateStudio";
import { SkillReview } from "@/components/SkillReview";
import { useAuth } from "@/contexts/AuthContext";
import { backend, type SkillDetail } from "@/lib/client/backend";
import { skillPageView, skillRoleOf } from "@/lib/skillRole";

export default function SkillPage() {
  const { id } = useParams<{ id: string }>();
  const { user, loading } = useAuth();
  const [skill, setSkill] = useState<SkillDetail | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (loading || !user) return;
    let alive = true;
    backend
      .getSkill(id)
      .then((row) => alive && setSkill(row))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [id, loading, user]);

  if (loading) return null;
  // A skill that will not load is shown by the review page, which words the refusal.
  if (failed) return <SkillReview skillId={id} readOnly />;
  if (!skill || !user) return null;
  const view = skillPageView(skillRoleOf(skill, user));
  if (view === "studio") return <SkillCreateStudio skillId={id} />;
  return <SkillReview skillId={id} readOnly={view === "readonly"} />;
}
