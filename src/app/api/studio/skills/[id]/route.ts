import { NextResponse } from "next/server";
import { ensureReady } from "@/lib/seed";
import { store } from "@/lib/store";
import {
  canViewSkill,
  isUser,
  requireAction,
  requirePage,
  samePrincipal,
} from "@/lib/server/sessionAuth";

export const runtime = "nodejs";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requirePage(req, "skill");
  if (!isUser(user)) return user;
  await ensureReady();
  const { id } = await params;
  const skill = store.skills.get(id);
  if (!skill || !canViewSkill(user, skill)) {
    return NextResponse.json({ error: `Unknown skill: ${id}` }, { status: 404 });
  }
  return NextResponse.json({ skill });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireAction(req, "skill.edit");
  if (!isUser(user)) return user;
  await ensureReady();
  const { id } = await params;
  const skill = store.skills.get(id);
  if (!skill) {
    return NextResponse.json({ error: `Unknown skill: ${id}` }, { status: 404 });
  }
  if (!samePrincipal(skill.owner, user.email)) {
    return NextResponse.json({ error: "Only the skill owner can change this skill." }, { status: 403 });
  }
  store.skills.delete(id);
  return NextResponse.json({ ok: true });
}
