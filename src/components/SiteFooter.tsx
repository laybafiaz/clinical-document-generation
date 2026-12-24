// Shown at the bottom of every page. No external links.
export function SiteFooter() {
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-8 gap-y-1.5 border-t border-hairline bg-white px-6 py-2.5 text-12 text-[#374151]">
      <span className="text-[13px] font-semibold tracking-tight text-ink">DocGen</span>
      <span>Copyright © {new Date().getFullYear()} DocGen.</span>
      <span className="font-semibold text-ink">Prototype · synthetic data only.</span>
    </footer>
  );
}
