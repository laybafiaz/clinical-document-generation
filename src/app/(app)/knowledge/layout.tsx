import type { ReactNode } from "react";
import { knowledgePrincipal } from "@/server/knowledge/v2/page-access";
export default async function Layout({ children }: { children: ReactNode }) {
  await knowledgePrincipal();
  return <>{children}</>;
}
