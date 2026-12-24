import type { AppNotice } from "@/lib/client/errors";

export function AppAlert({
  notice,
  onRetry,
  onDismiss,
}: {
  notice: AppNotice;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-[#f1d0cc] bg-[#fdecea] px-3 py-2 text-[13px] leading-5 text-[#b42318]"
    >
      <p className="min-w-0 flex-1">{notice.message}</p>
      <span className="flex shrink-0 items-center gap-2">
        {notice.retryable && onRetry && (
          <button type="button" className="font-medium underline underline-offset-2" onClick={onRetry}>
            Try Again
          </button>
        )}
        {onDismiss && (
          <button type="button" className="text-[#7f1d1d]" onClick={onDismiss} aria-label="Dismiss">
            Dismiss
          </button>
        )}
      </span>
    </div>
  );
}
