export function UploadWarnings({ warnings, onDismiss }: { warnings: readonly string[]; onDismiss: () => void }) {
  if (warnings.length === 0) return null;
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-2 rounded-lg border border-[#f1d0cc] bg-[#fdecea] px-3 py-2 text-[13px] leading-5 text-[#b42318]"
    >
      <ul className="min-w-0 flex-1 space-y-0.5">
        {warnings.map((warning) => <li key={warning}>{warning}</li>)}
      </ul>
      <button type="button" className="shrink-0 text-[#7f1d1d]" onClick={onDismiss} aria-label="Dismiss">
        Dismiss
      </button>
    </div>
  );
}
