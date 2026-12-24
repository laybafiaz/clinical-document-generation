# Knowledge interface components

These components provide the Knowledge menu, source conversations, feedback and Quality Review within the workspace shell.

- `KnowledgeMenu.tsx`: Sources, Standards and Quality navigation with role checks.
- `KnowledgeProvider.tsx`: catalog, filters, result scope and canonical review state.
- `sources/`: catalog, search results and source reader components.
- `SourceAskPanel.tsx`: independent source conversations.
- `AnswerText.tsx`: checked answers and citation links.
- `FeedbackControls.tsx`: chunk, table and answer votes.
- `ReviewView.tsx`: flagged tables and canonical history.
- `TableReview.tsx`: table review drawer and submissions.
- `StandardsAlpha.tsx`: static Standards ALPHA views.
- `BenchmarksEmpty.tsx`: unconfigured Benchmarks fallback.

Wrap workspace content in `KnowledgeProvider`, then use `useKnowledge` for catalog and scope state. `SourceAskPanel` uses the source conversation provider; requests go through `@/lib/knowledge/client`.

## Changes

New menu, provider, source Ask and Review components use search contract 2.3.
Source turns survive client navigation; Review keeps automatic flags separate from reviewer feedback.

Changes: Review uses shared filter fields, status badges, a styled checkbox and spaced actions; source counts use singular labels.

The Ask dock waits for the catalog before showing a scope count. Review requests are separate from catalog loads and dispatch once through effect replay, with one refresh for each filter change.

`QuestionsToTry.tsx` shows sample questions built from the sections and tables of the documents in scope, plus an optional hand-written file. Suggestions are requested once per distinct scope change, including effect replay. Scope requests debounce for 300 ms and abort on change; a 50-reply in-memory LRU cache avoids refetching previous scopes. Requests send scoped document IDs and omit them for all loaded documents. Local filtering still requires every source in scope. Group limits remain 9 for one group, 4 each for two, and 3 each for three or more, keeping curated questions first. Cards ask immediately in the current scope and disappear after the first turn. The source AI dock shares this panel.

Source content now uses contract 2 through the knowledge client. The menu, source conversations and Review share the current provider.
