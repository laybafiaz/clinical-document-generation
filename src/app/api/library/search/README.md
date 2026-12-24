# Library evidence search adapter

`route.ts` retrieves citable source excerpts for callers of the older Library search interface.

POST `/api/library/search` with `query`, optional `assetIds` and optional `k`. Query text is limited to 2,000 characters, chosen IDs to 20 and `k` to 20. An explicit empty ID list returns no evidence; omitted IDs select loaded catalog sources subject to the evidence helper’s 20-source cap.

## Changes

Replaces bundled retrieval with scoped service search and exact chunk reads.
`documentEvidence` returns at most five verified excerpts before the route applies `k`.
