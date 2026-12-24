import Link from "next/link";
import { SiteFooter } from "@/components/SiteFooter";
import { buttonClass } from "./classes";
export function NotAllowed() {
  return (
    <div className="flex min-h-screen flex-col bg-surface-base">
      <main className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-text-primary">
        <h1 className="text-24 font-semibold">Not allowed</h1>
        <p className="text-13 text-text-secondary">This page is not available to your role.</p>
        <Link href="/" className={buttonClass("secondary")}>
          Return home
        </Link>
      </main>
      <SiteFooter />
    </div>
  );
}
