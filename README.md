# DocForge

**AI-assisted drafting of regulatory and clinical documents, with every sentence cited to its source.**

Writers define a document type once as a *skill*: a Markdown file that lists the sections, the sources each section may draw on, and any mandatory wording. Authors then generate documents from published skills. Each section comes back cited to the pages it came from, and anything the sources can't support is flagged for a human instead of being made up.

![DocForge demo: build a skill, generate a document, review a cited section](docs/screenshots/demo.gif)

> **Prototype.** Every person, study and compound in the app is synthetic, except two public FDA documents used as sample sources.

## Quick start

Requirements: Node.js 22+ and npm 10+. You don't need an API key, a database or a cloud account.

```bash
git clone <this repo> docforge && cd docforge
npm ci
npm run dev
```

Open <http://localhost:3001> and click one of the demo accounts on the login page (password `demo`).

## A two-minute tour

**1. Build a skill.** Sign in as **Maya Patel (Skills Creator)**, open **Skill Studio**, then click **Create New Skill**. Describe the document, for example *"Create a skill for a Clinical Study Report synopsis from the protocol and the study results"*. The builder drafts the outline, wires each section to its sources and writes the skill file. You can then ask it to add, remove or rename sections.

![Skill builder](docs/screenshots/skill-builder.png)

**2. Generate a document.** Sign in as **Sarah Chen (Document Author)**, then click **Create New Document** and pick the *Product Quality Summary* skill. Every section is drafted from its sources and labelled:

| Status | Meaning |
|---|---|
| `FILLED · CITED` | Fully supported by the cited passages |
| `NEEDS VALIDATION` | Only partly supported; check before accepting |
| `NEEDS AUTHOR` | The sources don't cover it, so a person must write it (e.g. *Storage and Handling*: the label isn't among the sources) |

![Generated document](docs/screenshots/document.png)

**3. Review.** Click a section to see the skill's expectation for it, the citations and the confidence. Then Accept, Fill, Override or Flag it; every action is recorded as a correction event. **Export Word** produces a `.docx`.

![Section review](docs/screenshots/review.png)

**4. Govern.** **Jordan Lee (Business Administrator)** reviews skills submitted for publication. **Alex Rivera (System Administrator)** manages users and sees the audit trail and usage reports.

## Demo mode and real AI

| | Demo mode (default) | With `GEMINI_API_KEY` |
|---|---|---|
| Skill Builder chat | Rule-based builder: preset outlines for the sample document types, or the sections you list | Gemini |
| Document generation | Picks the most relevant passages from each section's sources and cites them | Gemini, grounded in the same sources |
| Help assistant | Built-in answers | Built-in answers |

Demo mode is deterministic and works fully offline. It says so wherever it answers (login page, chat replies, review panel), so it can't be mistaken for a live model. To use a real model:

```bash
cp .env.example .env.local
# set GEMINI_API_KEY=...   (free key: https://aistudio.google.com/apikey)
npm run dev
```

`GEMINI_MODEL` forces one model for every call. Running on Google Cloud (Vertex AI, BigQuery, Cloud Storage) is also supported through the `DOCGEN_WEB_*` variables in [`src/server/config.ts`](src/server/config.ts).

## How it works

```mermaid
flowchart LR
    U["Browser<br>React 19"] --> API["Next.js route handlers<br>src/app/api"]
    API --> AUTH["Sessions + RBAC<br>4 personas"]
    API --> SK["Skill Studio<br>builder chat, tests, publishing"]
    API --> GEN["Document generation<br>section by section"]
    SK & GEN --> AI{"AI mode"}
    AI -->|default| DEMO["Offline demo model<br>+ passage extraction"]
    AI -->|GEMINI_API_KEY| GEM["Gemini API"]
    AI -->|cloud project| VTX["Vertex AI"]
    GEN --> SRC[("Sample sources<br>src/data/sources")]
    API --> DATA[("In-memory store<br>or BigQuery + GCS")]
```

- **Skills** are Markdown with front matter ([example](src/data/skills/product-quality-summary.md)). Each section has an `Expectation`, its allowed `Sources` and any `Mandatory text`.
- **Generation** runs section by section. A section only sees the sources its skill names, and the result carries citations, a confidence score and a status.
- **Review** keeps every edit, accept and override as an event, so you can see how a document was built and who changed what.
- **Access control**: four personas with page- and action-level permissions ([design notes](docs/rbac-design.md)).

## Project layout

```text
src/
  app/            pages and API route handlers (Next.js App Router)
  components/     UI: Skill Studio, document workspace, review drawer, admin
  server/         auth, skills, skill sessions, documents, model clients (genai/)
  lib/            shared logic: skill parsing, model adapters, demo text extraction
  data/           the bundled sample skills and sources
tests/            Vitest suites (2,600+ tests)
docs/             design notes and screenshots
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server on port 3001 |
| `npm run build && npm start` | Production build and server |
| `npm test` | Unit and API tests (Vitest) |
| `npm run typecheck` | TypeScript, no emit |
| `npm run lint` | ESLint |

A `Dockerfile` is included for container builds.

## Tech stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Zod · Vitest · Playwright · `@google/genai` · `docx` for Word export
