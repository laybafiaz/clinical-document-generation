# Document agent client modules

These modules validate generation requests and stream calls to docgen-agents. They translate published skills, chosen sources and author inputs into the service contract.

- `contract.ts`: generation request, section and stream schemas, and the extraction answer (`ExtractResponse`).
- `request.ts`: source checks, principal IDs, section plans and bounded runs.
- `sourceAliases.ts`: reviewed source-label matching aliases.
- `instructions.ts`: instruction validation and logging-safe refusals.
- `client.ts`: authenticated generation stream and session cleanup, and `extract`, one PDF or Word file read by `POST /extract`.
- `plan.ts`: generation-plan requests and reply validation.

Use `buildGenerationRequest` before `agentsClient().generate`. Configure `AGENTS_URL` for the docgen-agents origin; HTTPS calls use a service-audience ID token and loopback calls omit it.

## Changes

The Skill Builder's test runs depend on `POST /extract` (contract `docgen-extract`, version 1) for PDF and Word inputs. `extract` sends the file as base64 with `options.images` and `options.renderPages` (the test run sends both true, one call per file), refuses a file over 20 MiB before sending (Cloud Run's 32 MiB request limit, with base64's third), and gives up after 65 s. A refusal keeps the agents' code (`too_many_pages`, `unsupported_media_type`, `media_type_mismatch`, `encrypted`, `unreadable_document`; a 413 is `too_large`), and any other failure is `unavailable`, `timeout`, `aborted` or `invalid_response`; it never throws. The answer is held to `ExtractResponse` and must name the type sent. Without `/extract` deployed a test run still runs: a Word file is read by the web, and a PDF is left out with a note (`src/server/skills/sample.ts`).

In `request.ts`, a sample run's uploads carry derived labels (`uploadLabels`: the file name as words, and the file's kind), matched by `declaredMatchesUpload`, and a run with one upload gets no source-matching note.

`catalogLookup` now calls search contract 2.1 `documents`, selects loaded sources and maps their document type to generation labels.
It checks active source access before the catalog call.
