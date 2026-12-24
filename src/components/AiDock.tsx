"use client";

import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Marked } from "marked";
import { useAuth } from "@/contexts/AuthContext";
import { backend } from "@/lib/client/backend";
import { SourceAskPanel } from "./knowledge/SourceAskPanel";
import { visibleChips } from "@/lib/navChips";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(href: string | null | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return null;
}

const assistantMarkdown = new Marked({ gfm: true, breaks: true });
assistantMarkdown.use({
  renderer: {
    html(token: { text: string } | string) {
      const raw = typeof token === "string" ? token : token.text;
      return escapeHtml(raw);
    },
    link(token: { href: string; text: string }) {
      const href = safeUrl(token.href);
      if (!href) return token.text;
      return `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${token.text}</a>`;
    },
    image(token: { href: string; text: string }) {
      const href = safeUrl(token.href);
      const alt = escapeHtml(token.text || "");
      if (!href) return alt;
      return `<img src="${escapeHtml(href)}" alt="${alt}" />`;
    },
  },
});

function renderMd(text: string): string {
  try {
    return assistantMarkdown.parse(text, { async: false }) as string;
  } catch {
    return escapeHtml(text);
  }
}

function AgentBubble({ text }: { text: string }) {
  const { canAccess } = useAuth();
  const chips = visibleChips(text, canAccess);
  const router = useRouter();
  return (
    <div className="ai-bubble ai-md">
      <div dangerouslySetInnerHTML={{ __html: renderMd(text) }} />
      {chips.length > 0 && (
        <div className="ai-chips">
          {chips.map((c) => (
            <button key={c.href} className="ai-chip" onClick={() => router.push(c.href)}>
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                aria-hidden
              >
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const STORAGE_KEY = "docforge-ai-open";

export const AssistantMark = () => (
  <svg className="ai-dots" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#6b38fb" d="M12 2.6 13.7 8.3 19.4 10 13.7 11.7 12 17.4 10.3 11.7 4.6 10 10.3 8.3Z" />
    <path fill="#6b38fb" d="M18.2 14.2 19.1 16.9 21.8 17.8 19.1 18.7 18.2 21.4 17.3 18.7 14.6 17.8 17.3 16.9Z" />
  </svg>
);

const QUICK = [
  {
    title: "What Can I Do on This Page?",
    prompt: "Based on the current page I am on, what actions can I take and what should I focus on first?",
    icon: (
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
        <path d="M12 17h.01" />
      </>
    ),
  },
  {
    title: "How Do I Get Started?",
    prompt:
      "I am new to this platform. Walk me through the first steps I should take to get productive on the current page.",
    icon: (
      <>
        <polygon points="5 3 19 12 5 21 5 3" />
      </>
    ),
  },
  {
    title: "What's My Next Step?",
    prompt:
      "Based on where I am in the platform right now, what is the logical next step I should take to move forward?",
    icon: (
      <>
        <line x1="5" y1="12" x2="19" y2="12" />
        <polyline points="12 5 19 12 12 19" />
      </>
    ),
  },
  {
    title: "How Do I Navigate the Platform?",
    prompt: "Give me a quick map of the platform — what each section does and where to go for common tasks.",
    icon: (
      <>
        <polygon points="3 11 22 2 13 21 11 13 3 11" />
      </>
    ),
  },
];

/** Collect visible text from the page body (trimmed, max 600 chars). */
function pageSnapshot(pathname: string): string {
  if (typeof window === "undefined") return pathname;
  const parts: string[] = [`Page: ${pathname}`];
  // grab headings and meaningful labels visible on screen
  const els = document.querySelectorAll("h1,h2,h3,[aria-label],[aria-roledescription],[data-page-context]");
  const seen = new Set<string>();
  for (const el of Array.from(els).slice(0, 30)) {
    const t = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    if (t && !seen.has(t)) {
      seen.add(t);
      parts.push(t);
    }
  }
  return parts.join(" | ").slice(0, 600);
}

type Msg = { role: "agent" | "user"; text: string };

type AiDockState = { open: boolean; toggle: (next: boolean) => void };
const AiDockContext = createContext<AiDockState | null>(null);

export function AiDockProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const sourceRoute = path.startsWith("/knowledge/sources") || path === "/knowledge/quality/review";
  const urlOpen =
    sourceRoute &&
    (params?.get("dock") === "open" ||
      params?.get("view")?.toLowerCase() === "ask" ||
      params?.get("tab")?.toLowerCase() === "ask");
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);
  const location = `${path}?${params?.toString() ?? ""}`;
  const [preference, setPreference] = useState<boolean | null>(() => {
    try {
      const stored = typeof window !== "undefined" ? sessionStorage.getItem(STORAGE_KEY) : null;
      return stored === null ? null : stored === "1";
    } catch {
      return null;
    }
  });
  const open =
    (urlOpen && dismissedQuery !== location) ||
    (preference ??
      (path === "/knowledge/sources" || path === "/knowledge/sources/search" || path === "/knowledge/quality/review"));
  function toggle(next: boolean) {
    setPreference(next);
    if (!next && urlOpen) {
      setDismissedQuery(location);
      const query = new URLSearchParams(params?.toString());
      query.delete("dock");
      if (query.get("tab")?.toLowerCase() === "ask") query.delete("tab");
      if (query.get("view")?.toLowerCase() === "ask") query.set("view", "sections");
      router.replace(`${path}${query.size ? `?${query}` : ""}`);
    }
    try {
      sessionStorage.setItem(STORAGE_KEY, next ? "1" : "0");
    } catch {}
  }
  return <AiDockContext.Provider value={{ open, toggle }}>{children}</AiDockContext.Provider>;
}

export function useAiDock() {
  const state = useContext(AiDockContext);
  if (!state) throw new Error("AI Assistant is only available inside the workspace.");
  return state;
}

export function AiDock() {
  const { user } = useAuth();
  const pathname = usePathname();
  const { open, toggle } = useAiDock();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [time] = useState(() => new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(el.scrollHeight, 120);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 120 ? "auto" : "hidden";
  }, [draft]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setMessages((prev) => [...prev, { role: "user", text: q }]);
    setDraft("");
    setBusy(true);
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), 30_000);
    try {
      const ctx = pageSnapshot(pathname);
      const history = messages.map((item) => ({ role: item.role, text: item.text }));
      const { reply } = await backend.assistantChat(q, ctx, history, abort.signal);
      setMessages((prev) => [...prev, { role: "agent", text: reply }]);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? "The request timed out. Please try again."
          : "Sorry, I couldn't reach the assistant. Please try again.";
      setMessages((prev) => [...prev, { role: "agent", text: msg }]);
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }

  const firstName = user?.name.split(" ")[0] ?? "there";
  const sourceContext = pathname.startsWith("/knowledge/sources") || pathname.startsWith("/knowledge/quality/review");
  if (open && sourceContext)
    return (
      <aside className="ai-dock" aria-label="AI Assistant">
        <div className="ai-panel">
          <header className="ai-head flex h-12 shrink-0 items-center gap-2 border-b border-hairline bg-white px-4">
            <AssistantMark />
            <span className="ai-head-title">Ask sources</span>
            <button
              type="button"
              className="ai-icon-btn"
              aria-label="Collapse AI Assistant"
              onClick={() => toggle(false)}
            >
              ×
            </button>
          </header>
          <SourceAskPanel onCitation={() => toggle(true)} />
        </div>
      </aside>
    );

  if (!open) {
    return (
      <aside className="ai-dock is-collapsed" aria-label="AI Assistant">
        <span className="title-mark mx-auto mt-3" aria-hidden="true" />
        <button type="button" className="ai-expand" aria-label="Expand AI Assistant" onClick={() => toggle(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <polyline points="9 6 15 12 9 18" />
          </svg>
        </button>
      </aside>
    );
  }

  return (
    <aside className="ai-dock" aria-label="AI Assistant">
      <div className="ai-panel">
        <header className="ai-head flex h-12 shrink-0 items-center gap-2 border-b border-hairline bg-white px-4">
          <AssistantMark />
          <span className="ai-head-title title-mark">AI Assistant</span>
          <div className="ai-head-actions">
            <button
              type="button"
              className="ai-icon-btn"
              aria-label="Collapse AI Assistant"
              onClick={() => toggle(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <polyline points="15 6 9 12 15 18" />
              </svg>
            </button>
          </div>
        </header>

        <div className="ai-body" ref={bodyRef}>
          {/* Welcome */}
          <div>
            <div className="ai-msg">
              <div className="ai-av">
                <AssistantMark />
              </div>
              <div className="ai-bubble">
                Hi {firstName}! I&rsquo;m your DocGen guide. I can help you use any page on this platform — tell me
                where you&rsquo;re stuck or what you&rsquo;re trying to do.
              </div>
            </div>
            {time && <div className="ai-time">{time}</div>}
          </div>

          {messages.map((m, i) => (
            <div key={i} className={m.role === "user" ? "ai-msg ai-user" : "ai-msg"}>
              {m.role === "agent" && (
                <div className="ai-av">
                  <AssistantMark />
                </div>
              )}
              {m.role === "agent" ? (
                <AgentBubble text={m.text} />
              ) : (
                <div className="ai-bubble ai-user-bubble">{m.text}</div>
              )}
            </div>
          ))}

          {busy && (
            <div className="ai-msg">
              <div className="ai-av">
                <AssistantMark />
              </div>
              <div className="ai-bubble ai-typing">
                <span />
                <span />
                <span />
              </div>
            </div>
          )}
        </div>

        {messages.length === 0 && (
          <div className="ai-actions">
            {QUICK.map((q) => (
              <button key={q.title} type="button" className="ai-card" onClick={() => void send(q.prompt)}>
                <span className="ai-card-ic">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    {q.icon}
                  </svg>
                </span>
                <span>
                  <strong>{q.title}</strong>
                </span>
              </button>
            ))}
          </div>
        )}

        <form
          className="ai-compose"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <div className="ai-box">
            <label className="sr-only" htmlFor="aiInput">
              Message the assistant
            </label>
            <textarea
              ref={inputRef}
              id="aiInput"
              rows={1}
              placeholder="Ask anything…"
              value={draft}
              disabled={busy}
              className="transition-[height] duration-150 no-scrollbar"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
            />
            <div className="ai-box-bar">
              <button className="ai-send" type="submit" aria-label="Send" disabled={busy || !draft.trim()}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3.5 12 21 4l-6.5 16-2-7-7.5-1Z" />
                </svg>
              </button>
            </div>
          </div>
          <p className="px-1 pt-1 text-[10.5px] text-faint text-center">AI can make mistakes — verify before use.</p>
        </form>
      </div>
    </aside>
  );
}
