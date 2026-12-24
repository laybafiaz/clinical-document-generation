import type { Metadata } from "next";
import { NewDocumentForm } from "@/components/NewDocumentForm";

export const metadata: Metadata = {
  title: "Documents",
};

export default function NewDocumentPage() {
  return <NewDocumentForm />;
}
