# Public web assets

Next.js serves the files here at paths below the web origin. The API description is a generated static file.

Read `/openapi.json` directly or open `/docs/api` after sign-in. `openapi.json` describes web routes. Regenerate the API file with `npm run openapi` from `services/docgen-web`.

## Changes

`openapi.json` lists the Knowledge operations and the protected image routes. The removed Library compatibility routes are no longer listed.

The generated public OpenAPI document includes optional metadata-only section summaries on page-window read replies. Regenerate it with `npm run openapi` after changing runtime schemas.

The generated web API includes the signed `/api/knowledge/suggestions` tool for sample questions for the documents in the library.

The generated OpenAPI document includes benchmark filters, response arrays and administrator permissions. Suggestion replies include optional `origin` (`curated` or `outline`) and allow up to 528 merged questions. Regenerate with `npm run openapi` after runtime schema changes.
