# ...path

Run artifact GET handler. It rejects traversal and unpublished objects through the artifact adapter. Gallery HTML receives a sandbox CSP. Reports download as Markdown; all responses use private no-store and nosniff headers.

Gallery viewing uses `?view=1` to embed manifest-verified PNGs as data URIs. This keeps the opaque iframe isolated when session cookies are unavailable to its image requests. Downloaded gallery HTML retains relative protected asset paths. Assembly reads at most six images at once and caps the input at 64 MiB.
