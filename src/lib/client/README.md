# Browser API clients

These helpers call the signed web API, decode errors and consume document streams. Current source clients live in `lib/knowledge`.

- `backend.ts`: signed browser API calls and session events.
- `api.ts`: browser request helpers.
- `transport.ts`: web error-envelope parsing.
- `errors.ts`: error messages.
- `documentChat.ts`: document chat requests.
- `expand.ts`: section expansion requests.
- `useGenerateStream.ts`: generation stream hook.
- `sse.ts`: server-sent event decoding.
- `questions.ts`: author input helpers.
- `decisions.ts`: author decision helpers.
- `activity.ts`: agent progress decoding.
- `resume.ts`: section selection after an interrupted run.
- `toast.ts`: action-feedback subscriptions.

Import the relevant client through `@/lib/client`. Source operations use `knowledgeClient` from `@/lib/knowledge/client`.

## Changes


`benchmarks.ts` reads the administrator dashboard without caching and validates its response. URL filters select scheduled or manual runs and SME slices.

Changed: source content uses contract 2. The direct store and compatibility APIs are removed; live library root/search/skills facades and Sources navigation redirects remain. Use the web root README for install and checks.
