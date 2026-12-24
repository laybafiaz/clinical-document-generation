# Conduct conformance tests

Scripted conversations with the Skill Builder, run on every pull request inside `npm test`. They check that the
server enforces the Builder's conduct whatever the model says: no re-asks of settled items, the template asked once,
rules kept when a turn is about one section, the export written into the skill's template, and so on (agent-conduct
design, section 7). The model is `MemoryGenAI` with replies the scenario scripts, so nothing touches the network.

- `harness.ts` plays a scenario: it starts a skill session with the in-memory stores and drives the chat through
  `postSessionMessage`, the function the messages route calls.
- `scenarios.test.ts` holds the ten scenarios, S1 to S10. All of them run.
- `compose.test.ts` is the separate check of the composed prompt layers.
- `validateTurn.test.ts` unit-tests each rule of the turn validator (`src/server/conduct/validateTurn.ts`) with
  hand-built turns.

## Adding a scenario

A scenario is a list of steps passed to `runScenario`:

```ts
await runScenario([
  user("It writes a site visit report.", [{ name: "Layout.docx", data: bytes, kind: "template" }]),
  model({ assistant_message: "Got it.", document_type: "Site visit report" }),
  expectThat((ctx) => expect(ctx.intake.items.find((i) => i.id === "template")?.status).toBe("satisfied")),
]);
```

- `userAnswering(accept, text?)` the colleague answers by card, accepting the entries with these ids (a list, or a function of the context to read them from the stored replies); the turn may be refused, as with `userMayFail`.
- `user(text, files?)` the colleague writes (`userMayFail` when the turn may be refused; see `ctx.lastError`). The `model(...)` steps right after it are the scripted replies for that
  turn (the first call, then a repair if the service makes one). A turn with none gets a bare acknowledgement. A turn
  the validator refuses with no repair scripted gets the service's own reply, logged as `fallback_turn`.
- `run(output?, body?)` the owner runs a test document; `ctx.exportDocument(iterationId)` gives the Word export.
- `expectThat(fn)` runs `fn` on the context so far: the skill record, the stored `messages`, the `intake` state, the
  `readiness` report, `asked` counts per intake item, and the `logs` and `reasons` captured from `console.warn` and `console.error` lines
  whose `at` starts with `skill-sessions/`.

## The rule

Scenarios assert behaviour through public surfaces only: the stored messages, the record, the intake state, the
readiness report, the reason-code log lines and the exported file. They never import an internal function of the
turn code, so they keep passing when the turn is rebuilt. Use synthetic names, ids and text only.

The nightly rubric against the real model (`evals/conduct/`, design 7.3) is a later story. These scenarios are shared
with it, but only this suite runs in CI today.
