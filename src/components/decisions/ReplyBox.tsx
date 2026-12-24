"use client";

import { useState } from "react";
import { parseReply, readBack, type ParsedReply } from "@/lib/decisionReply";
import type { Decision } from "@/lib/decisions";

// Answer by number in one message: "1. 10 mg 2. not applicable". The box shows exactly what it read, and what it
// did not and why, before anything is applied (lib/decisionReply.ts).
export function ReplyBox({
  decisions,
  disabled,
  onApply,
}: {
  decisions: Decision[];
  disabled?: boolean;
  onApply: (parsed: ParsedReply) => void;
}) {
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<ParsedReply | null>(null);

  return (
    <div className="mt-3">
      <label className="field-label" htmlFor="decisions-reply">
        Or reply by number
      </label>
      <textarea
        id="decisions-reply"
        className="field mt-1 w-full"
        rows={3}
        placeholder='1. 10 mg 2. not applicable'
        value={text}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          setParsed(null);
        }}
      />
      <div className="mt-1 flex gap-2">
        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || !text.trim()} onClick={() => setParsed(parseReply(text, decisions))}>
          Read reply
        </button>
        {parsed && parsed.read.length > 0 && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={disabled}
            onClick={() => {
              onApply(parsed);
              setParsed(null);
              setText("");
            }}
          >
            Apply what was read ({parsed.read.length})
          </button>
        )}
      </div>
      {parsed && (
        <div className="mt-2 text-[12.5px]" role="status">
          <p>{readBack(parsed)}</p>
          {parsed.unread.length > 0 && (
            <ul className="ml-4 list-disc text-muted">
              {parsed.unread.map((item, index) => (
                <li key={index}>
                  {item.number === null ? "Text" : `${item.number}`}: {item.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
