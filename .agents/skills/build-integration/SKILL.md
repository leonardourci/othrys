---
name: build-integration
description: Decide whether a part of Othrys should be a program of its own, and build it as a first-class integration that works alone, has one small documented interface and is installed, started, updated and explained by Othrys. Read before adding a program under apps/ that Othrys starts or asks, such as othrys-vitals or the voice server, and before changing how Othrys installs or reaches one.
---

# Build an integration

A first-class integration is a program that is useful without Othrys, and that Othrys makes feel built in. [othrys-vitals](../../../apps/vitals/README.md) and the [voice server](../../../voice-server/README.md) are the two examples.

## Should it be a program of its own?

- [ ] Yes, when somebody would use it without Othrys, and it also runs on computers that have no Othrys, has to keep running while Othrys restarts, or needs a language or an amount of memory the server should not carry.
- [ ] No, when it only works on Othrys's own data. That is a feature folder in `server/`.
- [ ] No, when a tool that people already have does it. Call that tool.

## The program

- [ ] **Alone.** It has its own folder in `apps/`, version, tests and README. It imports nothing from Othrys, and Othrys imports nothing from it. The README starts with how to use it without Othrys.
- [ ] **One small interface.** Commands for people and agents, and the same answers over HTTP. Agents are told the commands. The README documents the HTTP side well enough to work from when the commands are not there.
- [ ] **Answers that last.** Every answer carries the program's version. A new version may add a field. Renaming or removing one takes a new version of the address.
- [ ] **Honest.** What it does not know is empty, never guessed. The README lists what was tried and what was not.
- [ ] **Private.** It listens on its own computer only and refuses requests from web pages. Other computers reach it through `tailscale serve`.
- [ ] **Bounded.** What it saves has a limit in size and age, and the README names both.
- [ ] **Logged like Othrys.** One JSON line for each action, with `v`, `at`, `level`, `operation`, `ms` and an error's kind, following [Diagnostic logs](../../../docs/development.md#diagnostic-logs) and never holding private content. It logs its start and stop, its version, a source that stopped answering and a request that failed. Alone, the lines go to a small file it rotates itself, and a command prints them.

## In Othrys

- [ ] **Installs it** after a click that names the size, or with a command. It checks the size and the SHA-256 before the first start.
- [ ] **Starts it** so that a restart of Othrys does not end it, and finds the one that is already running.
- [ ] **Updates it** after an upgrade, without asking again.
- [ ] **Explains it.** Settings shows whether it is installed, running and which version, and says a failure in plain words. Its log lines go into Othrys's logs with their source.
- [ ] **Works without it.** Missing, stopped, old or slow, it takes only its own part of the page away. Nothing else waits for it, and it never blocks an agent.
- [ ] **Can be replaced** by an address in `settings.json`. Othrys then never starts, stops or updates it.

## Prove it

- [ ] Follow the README on a computer without Othrys.
- [ ] Stop the program while Othrys runs, and run an older one with a newer Othrys.
- [ ] Test Othrys against an answer the real program gave, not one written by hand.
