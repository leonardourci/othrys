---
name: write-script
description: Add or change a script or small program in the Othrys repository, such as a build step, CI helper, migration, cleanup or a command a person or agent runs by hand. Covers whether one is needed, choosing shell, TypeScript or a small Rust program, what to do before rewriting something to make it faster, and what a script must have before it moves or deletes anything. Read before adding a file under scripts/, making a script faster or moving code to Rust.
---

# Write a script

## Choose what fits the job

This holds for scripts and for small programs that are part of Othrys.

- [ ] Look first whether something does it already: an `othrys` command, a `package.json` script, or a tool the project has.
- [ ] Remove waste before choosing a faster language. Measure, and split the time into starting the program, our own code, and waiting for Git, GitHub, the network or the disk. Then make it run less: ask again only after something changed, make one call instead of ten, or keep the answer. Another language does not shorten the waiting.
- [ ] Keep what people see in the web page, so the phone, the browser and the desktop app all get it.

Then take the first one that is enough:

1. **Shell** for a few commands in a row.
2. **TypeScript** for reading and changing data, JSON, retries, one-off work and anything that needs a test. It shares the server's code and types. Add no script in another language, such as Python.
3. **A small Rust program** when it runs all the time, starts very often, reads very many files, must not lose data, or must run where nothing is installed. Othrys talks to it through its own small commands or API, as it does with the hook, the voice server and vitals. Try to put the work in one of those first. A new program must be built for every system, checked, downloaded, updated and logged, so ask the owner first and follow [build-integration](../build-integration/SKILL.md).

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
- [ ] To delete a folder, move it aside with one rename, check it there, and then delete it. Move it back when it holds unsaved work. When a stop left one aside, the next run checks it the same way: it moves back a folder with unsaved work and deletes any other.
- [ ] To move something to another place, copy it, compare the copy, and only then remove the original.
- [ ] Test a stop in the middle, a half-written file, a home already in use and a second run, always on a scratch home.
