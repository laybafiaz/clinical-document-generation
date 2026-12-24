// Shown inside the app frame while the next page's code and data load.
export default function Loading() {
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center" aria-busy="true">
      <div className="flex flex-col items-center gap-3">
        <div
          className="h-9 w-9 animate-spin rounded-full border-2 border-accent border-t-transparent"
          role="status"
          aria-label="Loading page"
        />
        <p className="text-[13px] text-muted">Loading…</p>
      </div>
    </div>
  );
}
