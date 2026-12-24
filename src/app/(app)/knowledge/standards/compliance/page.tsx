import { StandardsAlpha } from "@/components/knowledge/StandardsAlpha";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Page() {
  await knowledgePrincipal("knowledge-standards");
  return <StandardsAlpha area="Compliance" />;
}
