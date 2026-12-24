import { Suspense } from "react";
import { KnowledgeProvider } from "@/components/knowledge/KnowledgeProvider";
import { ActivityBar } from "@/components/ActivityBar";
import { AiDock, AiDockProvider } from "@/components/AiDock";
import { AppTopbar } from "@/components/AppTopbar";
import { RailNav } from "@/components/RailNav";
import { SiteFooter } from "@/components/SiteFooter";
import { Toaster } from "@/components/Toaster";

export default function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <Suspense fallback={<p role="status">Loading workspace…</p>}>
      <KnowledgeProvider>
        <AiDockProvider>
          <ActivityBar />
          <div className="relative flex h-dvh flex-col overflow-hidden bg-[#f6f7f9]">
            <div className="flex min-h-0 flex-1">
              <RailNav />
              <div className="flex min-w-0 flex-1 flex-col">
                <AppTopbar />
                <div className="flex min-h-0 min-w-0 flex-1">
                  <AiDock />
                  <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">{children}</div>
                </div>
              </div>
            </div>
            <SiteFooter />
          </div>
          <Toaster />
        </AiDockProvider>
      </KnowledgeProvider>
    </Suspense>
  );
}
