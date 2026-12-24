# benchmarks

Benchmark dashboard components. `BenchmarksView` loads administrator results and URL filters. The score, run, failure, gold, retrieval and target panels use the application tokens and native tables. Trends include text tables. The gallery iframe isolates generated HTML from the parent page.

Gallery viewing uses `?view=1` to embed manifest-verified PNGs as data URIs. This keeps the opaque iframe isolated when session cookies are unavailable to its image requests. Downloaded gallery HTML retains relative protected asset paths. Assembly reads at most six images at once and caps the input at 64 MiB.

Current gold bars have a count table and separate snapshot labels. Scoped trends use filtered row aggregates. Recall charts retain their additive denominator table.

Filters and table columns use Source, with `source` as the URL key.
