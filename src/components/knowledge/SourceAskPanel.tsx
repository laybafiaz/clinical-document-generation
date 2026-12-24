"use client";
import { assertPrintedCitations } from "@/lib/knowledge/citations";
import { FeedbackControls } from "./FeedbackControls";
import { countLabel } from "@/lib/knowledge/labels";
import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useKnowledge } from "./KnowledgeProvider";
import { knowledgeClient, KnowledgeError } from "@/lib/knowledge/client";
import { sourceDocumentHref } from "@/lib/knowledge/navigation";
import { hitPassage } from "@/lib/knowledge/passage";
import type { ToolResponse } from "@/shared/knowledge/v2/types";
import { Popover } from "@/components/ui/Popover";
import { buttonClass } from "@/components/ui/classes";
import { AnswerText } from "./AnswerText";
import { QuestionsToTry } from "./QuestionsToTry";
type Turn = {
  question: string;
  scope: string[];
  answer?: ToolResponse<"answer">;
  excerpts?: ToolResponse<"search">;
  error?: string;
};
type Conversation = {
  turns: Turn[];
  conversationId: string | null;
  pending: boolean;
  draft: string;
  setDraft: (text: string) => void;
  askAbout: (question?: string, docIds?: string[]) => Promise<void>;
  newSourceConversation: () => void;
  chosen: string[] | null;
  setChosen: (ids: string[] | null) => void;
  widened: boolean;
  setWidened: (wide: boolean) => void;
};
const Context = createContext<Conversation | null>(null);
export function SourceConversationProvider({ children }: { children: ReactNode }) {
  const state = useKnowledge(),
    path = usePathname();
  const [turns, setTurns] = useState<Turn[]>([]),
    [conversationId, setConversationId] = useState<string | null>(null),
    [pending, setPending] = useState(false),
    [draft, setDraft] = useState(""),
    [chosen, setChosen] = useState<string[] | null>(null),
    [widened, setWidened] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const scope =
    chosen ??
    (widened
      ? state.documents.filter((d) => d.status === "loaded").map((d) => d.doc_id)
      : path === "/knowledge/sources/search"
        ? state.resultDocIds || []
        : state.scopeDocIds);
  async function askAbout(question = draft, docIds = scope) {
    const q = question.trim(),
      ids = docIds.filter((id) => state.documents.some((d) => d.doc_id === id && d.status === "loaded"));
    if (!q || pending || !ids.length) return;
    const abort = new AbortController();
    active.current = abort;
    setPending(true);
    setDraft("");
    const turn: Turn = { question: q, scope: [...ids] };
    setTurns((v) => [...v, turn]);
    let completed: Turn = turn;
    try {
      const answer = await knowledgeClient.call(
        "answer",
        { question: q, doc_ids: ids, ...(conversationId ? { conversation_id: conversationId } : {}) },
        { signal: abort.signal },
      );
      // Figure descriptions never form printed evidence.
      if (
        answer.citations.some(
          (c) => state.documents.find((d) => d.doc_id === c.doc_id)?.status !== "loaded" || !ids.includes(c.doc_id),
        )
      )
        throw new KnowledgeError(502, "Answer cited a source outside this scope.");
      await assertPrintedCitations(answer, ids, knowledgeClient, abort.signal);
      completed = { ...turn, answer };
      if (!abort.signal.aborted) setConversationId(answer.conversation_id);
    } catch (error) {
      if (abort.signal.aborted) return;
      if (
        (error instanceof KnowledgeError && [503, 504].includes(error.status)) ||
        (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))
      ) {
        try {
          completed = {
            ...turn,
            excerpts: await knowledgeClient.call(
              "search",
              { query: q, doc_ids: ids, k: 6, mode: "hybrid", kinds: ["section", "table"] },
              { signal: abort.signal },
            ),
          };
        } catch {
          completed = { ...turn, error: "Source answer and excerpts are unavailable." };
        }
      } else completed = { ...turn, error: error instanceof Error ? error.message : "Source answer is unavailable." };
    } finally {
      if (!abort.signal.aborted) {
        setTurns((v) => v.map((t) => (t === turn ? completed : t)));
        setPending(false);
        active.current = null;
      }
    }
  }
  const reset = () => {
    active.current?.abort();
    active.current = null;
    setTurns([]);
    setConversationId(null);
    setPending(false);
    setDraft("");
  };
  return (
    <Context.Provider
      value={{
        turns,
        conversationId,
        pending,
        draft,
        setDraft,
        askAbout,
        newSourceConversation: reset,
        chosen,
        setChosen,
        widened,
        setWidened,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useSourceConversation() {
  const state = useContext(Context);
  if (!state) throw new Error("Source conversation is unavailable.");
  return state;
}
export function SourceAskPanel({ onCitation }: { onCitation?: () => void }) {
  const source = useKnowledge(),
    thread = useSourceConversation(),
    path = usePathname(),
    anchor = useRef<HTMLButtonElement>(null),
    also = useRef<HTMLButtonElement>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false),
    [alsoOpen, setAlsoOpen] = useState(false);
  const scope =
    thread.chosen ??
    (thread.widened
      ? source.documents.filter((d) => d.status === "loaded").map((d) => d.doc_id)
      : path === "/knowledge/sources/search"
        ? source.resultDocIds || []
        : source.scopeDocIds);
  useEffect(() => {
    if (input.current) {
      input.current.style.height = "auto";
      input.current.style.height = `${Math.min(144, Math.max(48, input.current.scrollHeight))}px`;
      input.current.style.overflowY = input.current.scrollHeight > 144 ? "auto" : "hidden";
    }
  }, [thread.draft]);
  return (
    <>
      <div className="knowledge-ask-scope">
        <button
          ref={anchor}
          className={buttonClass("secondary", "sm")}
          disabled={source.status !== "ready"}
          onClick={() => setOpen(true)}
        >
          {source.status === "loading"
            ? "Loading sources…"
            : source.status === "error"
              ? "Sources unavailable"
              : `${countLabel(scope.length, "source")} in scope`}
        </button>
        <button
          className={buttonClass("ghost", "sm")}
          onClick={() => {
            thread.setChosen(null);
            thread.setWidened(true);
          }}
        >
          Widen to all sources
        </button>
        <button className={buttonClass("ghost", "sm")} onClick={thread.newSourceConversation}>
          New conversation
        </button>
        <Popover open={open} anchorRef={anchor} title="Choose sources" onClose={() => setOpen(false)}>
          {source.documents.map((doc) => (
            <label key={doc.doc_id} className="knowledge-source-choice">
              <input
                type="checkbox"
                disabled={doc.status !== "loaded"}
                checked={scope.includes(doc.doc_id)}
                onChange={(e) =>
                  thread.setChosen(e.target.checked ? [...scope, doc.doc_id] : scope.filter((id) => id !== doc.doc_id))
                }
              />
              {doc.title || doc.source_id || doc.doc_id}
            </label>
          ))}
        </Popover>
      </div>
      <div className="ai-body">
        {source.status === "loading" && <p role="status">Loading source catalog…</p>}
        {source.status === "error" && <p role="alert">{source.error}</p>}
        {source.status === "ready" && !scope.length && (
          <p>No readable sources are in scope. Choose sources or explicitly widen.</p>
        )}
        {!thread.turns.length && <p>Ask about the sources in this scope. Check citations against the printed page.</p>}
        <QuestionsToTry
          documents={source.documents}
          scope={scope}
          visible={!thread.turns.length}
          onAsk={(question) => void thread.askAbout(question, scope)}
        />
        {thread.turns.map((turn, i) => (
          <div key={i}>
            <div className="ai-msg ai-user">
              <div className="ai-bubble ai-user-bubble">{turn.question}</div>
            </div>
            <div className="ai-bubble">
              {turn.answer ? (
                <>
                  <AnswerText answer={turn.answer} onCitation={onCitation} />
                  <FeedbackControls target={{ kind: "answer", id: turn.answer.message_id }} label="Source answer" />
                </>
              ) : turn.excerpts ? (
                <>
                  <strong>Source excerpts; answer unavailable</strong>
                  {turn.excerpts.hits.map((hit) => (
                    <p key={hit.chunk_id}>
                      <Link
                        onClick={onCitation}
                        href={sourceDocumentHref({
                          docId: hit.doc_id,
                          page: hit.page_start,
                          chunkId: hit.chunk_id,
                          passage: hitPassage(hit),
                        })}
                      >
                        {hit.text} · page {hit.page_start}
                      </Link>
                    </p>
                  ))}
                </>
              ) : turn.error ? (
                <p role="alert">{turn.error}</p>
              ) : (
                <p role="status">Reading sources…</p>
              )}
            </div>
          </div>
        ))}
        {thread.turns.at(-1)?.answer && (
          <>
            <button ref={also} className={buttonClass("ghost", "sm")} onClick={() => setAlsoOpen(true)}>
              Also searched
            </button>
            <Popover open={alsoOpen} anchorRef={also} title="Also searched" onClose={() => setAlsoOpen(false)}>
              {thread.turns.at(-1)!.answer!.retrieved.map((hit) => (
                <p key={hit.chunk_id}>
                  {hit.doc_id} · {hit.chunk_id}
                </p>
              ))}
            </Popover>
          </>
        )}
      </div>
      <form
        className="ai-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void thread.askAbout();
        }}
      >
        <div className="ai-box">
          <label className="sr-only" htmlFor="source-question">
            Ask sources
          </label>
          <textarea
            ref={input}
            id="source-question"
            rows={2}
            placeholder="Ask sources…"
            value={thread.draft}
            disabled={thread.pending}
            onChange={(e) => thread.setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void thread.askAbout();
              }
            }}
          />
          <div className="ai-box-bar">
            <button
              type="submit"
              className="ai-send"
              aria-label="Send source question"
              disabled={thread.pending || !scope.length || !thread.draft.trim()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3.5 12 21 4l-6.5 16-2-7-7.5-1Z" />
              </svg>
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
