---
name: write-script
description: Add or change a script in Othrys, such as a build step, CI helper, migration, cleanup or a command a person or agent runs by hand. Covers whether a script is needed, how to find what makes one slow, choosing shell, TypeScript or Rust, and what a script must have before it moves or deletes anything. Read before adding a file under scripts/ or making a script faster.
---

# Write a script

## Is a script needed?

- [ ] Look first for an `othrys` command, a `package.json` script or a tool the project already has.
- [ ] When it runs often, make it run less: ask again only after something changed, make one call instead of ten, or keep the answer.
- [ ] Measure before making a script faster. Split its time into starting the program, our own code, and waiting for Git, GitHub, the network or the disk. Another language shortens only the first two.

## Choose the language

1. **Shell** for a few commands in a row, with no data to parse and nothing to remember between runs. Once it needs a list, JSON, a retry or a test, use TypeScript.
2. **TypeScript** for everything else. It shares the server's code, types and tests. Add no script in another language, such as Python.
3. **Rust** when the program must work without Node, or when measurements show that TypeScript is too slow for one that starts very often while somebody waits or runs all the time. Try to put it in a Rust program the repository already ships, such as the [hook program](../othrys-write-hooks/SKILL.md). A new one must be built for every system, checked, downloaded, updated and logged, so ask the owner first and follow [build-integration](../build-integration/SKILL.md).

## Every script

- [ ] Put it in the `scripts/` folder of its job, start it from `package.json`, and add its folder to the layout table in `AGENTS.md`.
- [ ] Check the input first. A wrong call prints one usage line and exits with 2.
- [ ] Make a second run safe: it finishes what the first left, or says there is nothing to do.
- [ ] Stop at the first failure with an exit code other than 0. Say in one line what failed, on which file, and what to do.
- [ ] Give every call to another program or the network a time limit, and never wait for keyboard input.
- [ ] End with one line that says what was done and to how many. A script that runs by itself also [logs](../write-logs/SKILL.md) its result and duration.
- [ ] Test what it does through the script itself, as [Testing](../../../docs/testing.md#writing-a-test) describes.

## When it moves or deletes

- [ ] Change nothing by default: list what would happen, and do it only with `--apply`. List what stays too, with the reason.
- [ ] First leave alone every folder that a running program or another task uses.
- [ ] To delete a folder, move it aside with one rename, check it there, and then delete it. Move it back when it holds unsaved work. The next run finds a folder that a stop left aside, and moves it back or finishes the delete.
- [ ] To move something to another place, copy it, compare the copy, and only then remove the original.
- [ ] Test a stop in the middle, a half-written file, a home already in use and a second run, always on a scratch home.
