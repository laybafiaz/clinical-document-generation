# Platform assistant replies

`chat.ts` builds the platform assistant prompt, bounded history and fallback replies. This assistant handles application guidance independently of source Ask.

Call `assistantReply(deps, user, body)` from the assistant chat route. It uses the configured assistant model with a 25-second timeout and returns `live: false` for fallback replies.

## Changes

The prompt and navigation fallback now name the Knowledge menu, Sources, Standards ALPHA and Quality Review.
Benchmarks is described as administrator-only.
