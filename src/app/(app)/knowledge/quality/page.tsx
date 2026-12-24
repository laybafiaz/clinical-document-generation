import { redirect } from "next/navigation";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page() {
  await knowledgePrincipal("knowledge-review");
  redirect("/knowledge/quality/review");
}
