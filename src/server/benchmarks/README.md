# benchmarks

Read-only benchmark adapters. `store.ts` reads the eight dashboard views with typed filters and bounded queries. `artifacts.ts` validates completed-run prefixes, publication manifests, generations and checksums. `types.ts` preserves nullable rates and rejects unsafe numbers. `schemas.ts` checks source rows. Routes inject these adapters through server dependencies.

Gallery viewing uses `?view=1` to embed manifest-verified PNGs as data URIs. This keeps the opaque iframe isolated when session cookies are unavailable to its image requests. Downloaded gallery HTML retains relative protected asset paths. Assembly reads at most six images at once and caps the input at 64 MiB.

Current gold counts group distinct questions by status, author, source and kind. Scoped headline metrics and recall aggregate source numerators and denominators in SQL. Selected run filters retain historical artifact links.
