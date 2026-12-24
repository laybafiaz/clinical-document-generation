import { BackendError } from "@/lib/client/backend";

export type NoticeArea = "page" | "thread" | "actions";

export type AppNotice = {
  area: NoticeArea;
  message: string;
  retryable: boolean;
  code: string;
};

const HIDDEN = /reauthenticat|application-default|gcloud|invalid_grant|refresh token|credentials|unavailable right now/i;
const NETWORK = /failed to fetch|networkerror|timeout|abort|load failed/i;

function rawMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function noticeFromError(err: unknown, area: NoticeArea): AppNotice {
  if (err instanceof BackendError) {
    if (err.status === 401 || err.code === "session_expired" || err.code === "not_authenticated") {
      return {
        area: "page",
        message: "Your session expired. Sign in again.",
        retryable: false,
        code: err.code || "unauthenticated",
      };
    }
    if (err.status === 403) {
      return {
        area,
        message: err.message || "You do not have access to do that.",
        retryable: false,
        code: err.code || "forbidden",
      };
    }
    if (err.status === 404) {
      return {
        area,
        message: err.message || "That record was not found.",
        retryable: false,
        code: err.code || "not_found",
      };
    }
    if (err.status === 409 || err.status === 422) {
      return { area, message: err.message, retryable: false, code: err.code || "invalid" };
    }
    if (
      err.status >= 500 ||
      err.code === "assistant_unavailable" ||
      err.code === "backend_unavailable" ||
      HIDDEN.test(err.message)
    ) {
      return unavailable(area, err.code || "unavailable");
    }
    return { area, message: err.message, retryable: false, code: err.code || "error" };
  }

  const text = rawMessage(err);
  if (HIDDEN.test(text)) return unavailable(area, "unavailable");
  if (NETWORK.test(text)) {
    return {
      area,
      message: "The connection dropped. Check your network and try again.",
      retryable: true,
      code: "network",
    };
  }
  return { area, message: text || "Something went wrong.", retryable: false, code: "error" };
}

function unavailable(area: NoticeArea, code: string): AppNotice {
  return {
    area,
    message:
      area === "thread"
        ? "The skill assistant could not finish that reply. Your message is saved. Try again."
        : "The service is temporarily unavailable. Try again.",
    retryable: true,
    code,
  };
}
