---
name: write-logs
description: Add or change a diagnostic log line in the Othrys server, in the page, or in a separate program such as the voice server or othrys-vitals that keeps the same standard alone and together with Othrys. Covers whether a line is needed, its operation, level, fields and ids, what must stay out, and how to check it. Read before calling log(), adding a log field or writing a program's own logs.
---

# Write logs

[Logging](../../../docs/logging.md) holds the rules and how to read the lines. This skill is the order to work in.

## Before

- [ ] Name the question the line answers, such as "why did this wait?". Without one, write no line.
- [ ] Check that no line answers it already. In the server, commands, HTTP requests, subprocesses run through `runProcess` (`exec`) and failures inside `background()` log themselves.
- [ ] Estimate how often it happens. Many times a second means `detailed: true` or a count in the next sample.

## In the server

- [ ] Call `log()` from `#diagnostics/diagnostics.ts` once, when the action ends, with `ms: performance.now() - started`.
- [ ] Name the operation `<area>.<what>` in lower case. Put what varies in `name`, from a small fixed set, so `debug performance` can group it.
- [ ] Give the ids you have: `titanId`, `taskId`, `sessionId`, and a `correlationId` for an action with several lines. `requestId` is added for you.
- [ ] For a failure, set `level: 'error'` and pass the caught value as `error`; use `level: 'warn'` when the work goes on. A retry passes the first failure's `operationId`. Never put the error's message in another field.
- [ ] Reuse a field of `LogFields` in `core/log-line.ts`. A new one is added there and in `FIELDS` below it.

## In the page

- [ ] Call `log()` from the page's `app/log.ts`. The operation is `page.` and lower-case letters and hyphens; the server refuses any other. The tab and the Titan on screen are added for you.
- [ ] Add a new field to `PAGE_TEXT_FIELDS` or `PAGE_NUMBER_FIELDS` too, or the server drops it.
- [ ] Never log what somebody typed, a task's title or a DOM path.

## In a separate program

- [ ] Follow [A program of its own](../../../docs/logging.md#a-program-of-its-own) for the line, the files and the stream. It imports nothing from Othrys.
- [ ] Write every line through one function, which sets `v`, `at`, `level`, `source` and `pid`.
- [ ] In Othrys, add the operation and the shape of each new field to the check that reads the program's lines.
- [ ] List the operations in the program's README, with the log folder and its limits.
- [ ] Try it alone, with Othrys, and with Othrys stopped for a while in between.

## Check it

- [ ] Do the action once, then read the line with `jq` as the page shows. Read every field for private text.
- [ ] Make the action fail once and check that the line names the cause without the message.
- [ ] Add or extend a test in `tests/diagnostics/observability.test.ts`, or in the program's own tests, that fails without the line.
- [ ] Update [Logging](../../../docs/logging.md) when a rule changed, and [Diagnostic logs](../../../docs/development.md#diagnostic-logs) when what a line measures did.
