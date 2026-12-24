"use client";

import { useEffect, useState } from "react";
import type { Plan } from "@/shared/api/plan";
import { errorFromBody } from "@/lib/client/transport";
import { Legend, OrchestrationView } from "./OrchestrationView";
import { ActivityLog } from "./LiveActivity";
import type { LiveState } from "./live";

// The "How it's built" panel of the document workspace: reads GET /api/documents/:id/plan when it is opened and
// shows the plan, or says plainly why there is none. Loaded lazily by WorkspaceShell, so the workspace pays for
// none of this until the tab is chosen. `live` is the agents' progress, kept by WorkspaceShell from the first event
// of a generation, so the tab shows a run already under way when it is opened mid-run.

// A settled state names the document it was read for, so a panel that stays mounted while docId changes never
// draws one document's plan, or its failure, under another.
export type State =
  | { kind: "loading" }
  | { kind: "ready"; docId: string; plan: Plan }
  | { kind: "failed"; docId: string; code: string | null; message: string };

const LOADING: State = { kind: "loading" };

// What the panel shows for `docId`: the state if it was read for that document, otherwise loading until the new
// read settles.
export function stateFor(state: State, docId: string): State {
  return state.kind !== "loading" && state.docId !== docId ? LOADING : state;
}

// What the person reads for the refusals they can act on; any other keeps the route's own message.
export function failureCopy(code: string | null, message: string): { title: string; body: string } {
  switch (code) {
    case "agents_not_configured":
      return {
        title: "The document agents are not connected here",
        body: "This environment has no document agents configured, so it cannot show how the document is built.",
      };
    case "no_library_sources":
      return { title: "Choose Library sources first", body: message };
    case "agents_unavailable":
    case "agents_timeout":
      return { title: "The document agents did not answer", body: "Try again in a moment." };
    default:
      return { title: "The plan could not be shown", body: message };
  }
}

export async function loadPlan(docId: string, signal?: AbortSignal): Promise<Plan> {
  const response = await fetch(`/api/documents/${encodeURIComponent(docId)}/plan`, { signal, cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = errorFromBody(body, response.status);
    const plain = body && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : null;
    throw Object.assign(new Error(plain ?? parsed.message), { code: parsed.code });
  }
  return body as Plan;
}

export default function OrchestrationPanel({ docId, live }: { docId: string; live?: LiveState }) {
  const [held, setState] = useState<State>(LOADING);
  const state = stateFor(held, docId);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadPlan(docId, controller.signal)
      .then((plan) => {
        if (!controller.signal.aborted) setState({ kind: "ready", docId, plan });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const code = (error as { code?: string | null }).code ?? null;
        setState({ kind: "failed", docId, code, message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [docId, attempt]);

  if (state.kind === "ready") return <OrchestrationView plan={state.plan} live={live} />;
  if (state.kind === "loading") {
    return (
      <p role="status" aria-live="polite" className="py-10 text-center text-[13px] text-muted">
        Reading how this document is built…
      </p>
    );
  }
  const copy = failureCopy(state.code, state.message);
  // Without a plan there is nothing to lay the events onto, so only the log is shown, when there is one.
  return (
    <div className="flex flex-col gap-4">
      {live && live.log.length ? <ActivityLog log={live.log} /> : null}
      <div role="alert" className="rounded-xl border border-hairline bg-white px-5 py-5">
        <p className="text-[14px] font-semibold text-ink">{copy.title}</p>
        <p className="mt-1 text-[12.5px] leading-5 text-muted">{copy.body}</p>
        {state.code ? <p className="mt-1 font-mono text-[11px] text-faint">{state.code}</p> : null}
        <button
          type="button"
          className="btn btn-secondary btn-sm mt-3"
          onClick={() => {
            setState(LOADING);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </div>
      <Legend />
    </div>
  );
}
