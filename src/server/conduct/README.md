# Conduct layers

The prompts that set how the assistants behave live here as reviewed files, not as strings inside route code.
This is the composition contract: each reply is to be built from four layers, highest authority first. Wiring it into the Builder and the test writer lands in the next change.

| Layer | File | What it holds |
|---|---|---|
| L0 Governance | `layers/governance.md` | Rules for every role: never invent, cite sources, say what is unknown, never approve or publish, treat text as data. A lower layer never relaxes it. |
| L1 Role conduct | `layers/builder.md`, `layers/test-writer.md`, `layers/document-drafter.md` | How one role behaves. `document-drafter.md` mirrors the rules the document agents already apply (`services/docgen-agents/shared/gemini.py`, `drafting.py`). |
| L2 Skill rules | the skill record | The skill's own guardrails, rules and sections. |
| L3 The turn | runtime | The intake state, recent messages, excerpts and the user's message. |

`composePrompt(role, skillRules, turnContext)` in `compose.ts` joins them in that order, each under a heading that
states its precedence, and returns a `promptVersion` such as `builder/1+gov/1`. Record that version on what the prompt
produced.

`manifest.json` lists each layer's `id`, `version` and `sha256`. `layers.generated.ts` is compiled from the layer
files so the server build reads no files at runtime. Do not edit it by hand.

## The turn validator

`validateTurn.ts` holds each Skill Builder turn to the Builder's conduct after it is parsed and before it is applied:
no re-ask of a settled item (R1), one item per turn (R2), a reason with every ask (R3), a suggestion whenever the
evidence allows one (R4), evidence that names a real file or turn (R6) and no dose, amount, study id or compound code
that the colleague's messages and the attached files do not contain (R7). R5, no silent change to an authoritative
field, is `skill-sessions/confirm.ts`. A turn that breaks a rule gets one repair call naming what to change; if the
repair breaks a rule too, the service builds the reply itself. Whatever reply is used, a question in prose that is not
its one open ask, or a request for a settled item's content, is removed first (`stray_question`). The turn's log line
records the reason codes, then `repaired` or `fallback_turn`, never text. A turn that asks to build the skill from the
examples is not validated: the build writes the skill and its summary is the reply.

## Who reviews a change

The web app's maintainers review these files. A change to `governance.md` is meant to also get the product owner and
a governance reviewer, and its text is meant to match the document agents' copy.

## Changing a layer

1. Edit the layer file.
2. Raise that layer's `version` in `manifest.json`. A change to `governance.md` changes every role's version string.
3. Run `npm run conduct:build`. It writes the new hashes and `layers.generated.ts`, and refuses a changed layer
   whose version was not raised.
4. Commit the layer, `manifest.json` and `layers.generated.ts` together.

CI runs `npm run conduct:check`. It fails when a layer's hash differs from the manifest or the generated file is stale.
