# othrys-vitals

Says how a computer is doing: cores in use, heat, memory, disk and battery. It is one small program without a window, needs no admin rights and uses nothing from Othrys. It only reads: what the computer measures, and the name, processor time and memory of its processes, never their arguments. All it saves is its own history, log, runs, waiting line and the computer's name.

## Use it

```sh
othrys-vitals                                      # right now; the same as othrys-vitals now
othrys-vitals day                                  # the last 24 hours
othrys-vitals history --from 2026-12-24T15:00:00Z  # any time it was watched; --to ends it
othrys-vitals run -- ./gradlew assemble            # run a command and keep what it used
othrys-vitals runs                                 # what ran, how long and what it used
othrys-vitals when --memory 6G -- pnpm test        # wait until that much is free, then run it
othrys-vitals line                                 # what runs from the line, what waits and what for
othrys-vitals line front <id>                      # move a waiting job; also start, before and remove
othrys-vitals name "Homelab"                       # the name shown for this computer
othrys-vitals serve                                # watch, keep the history and answer over HTTP
othrys-vitals install                              # start it now and at every login
othrys-vitals share                                # let your other computers on Tailscale ask this one
othrys-vitals logs                                 # what the program itself did
```

```text
Homelab
Threads  3 of 8 in use
Heat     79 °C, normal
Memory   7 of 31 GB in use
Disk     237 of 452 GB in use
Battery  100%, plugged in
Vitals   0.2% of a core, 12 MB of memory, writes 6 MB a day
```

`now` takes about a second, because core use is measured between two moments. `now`, `day`, `history`, `runs`, `line` and `name` take `--json`.

`day` and `history` show what `serve` watched. A row says how much was used on average and at most, in the time zone of the computer:

```text
Homelab, Dec 23 15:00 to Dec 24 15:00
Time          Cores in use     Heat               Memory
Dec 23 15:00  1.2 (most 6)     61 °C (most 83)    12 GB
              nothing read: asleep or off
Dec 24 09:00  4.8 (most 8)     78 °C (most 92)    19 GB, 41 min watched
Hot for 14 minutes, last at Dec 24 09:32
```

## Keep it running

`othrys-vitals install` copies the program to `~/.othrys-vitals/bin`, starts `serve` and lets it start again by itself whenever you sign in. Nobody needs admin rights for it. Run it again with a newer program to update; the history stays. `othrys-vitals uninstall` stops it and takes the program away, but leaves the history, the name and the settings.

| System | What starts it |
| --- | --- |
| Mac | the LaunchAgent `local.othrys.vitals`. macOS tells you once that an item was added |
| Linux | the systemd user service `othrys-vitals`. To start it with the computer, before anybody signs in, run `loginctl enable-linger` |
| Windows | the entry `othrys-vitals` in your user's `Run` key. A window may show for a moment when you sign in |

It runs at normal priority. With low priority a Mac under load read up to 20 seconds late and lost minutes, and a busy moment is the one worth looking back at.

## What ran

`othrys-vitals run -- <command>` runs a command as if you had typed it alone, with its own input, output and exit code, and keeps how long it took and what it used. `--name` gives it a name, `--kind` a kind and `--ref` a pointer of yours, such as the ID of a ticket. When `serve` does not run, the command runs all the same and only the record is missing.

```text
Started       Took              Cores           Memory                  Name
Dec 24 15:31  4 s so far        0.4 (most 1)    210 MB (most 230 MB)    Titan's turn
Dec 24 15:02  18 min            6.1 (most 8)    9.0 GB (most 14.0 GB)   Android build, exit code 1
```

Other programs on the computer can say what they run, too, with one call when it starts and one when it ends:

```sh
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:4748/v1/runs \
  -d '{"id": "turn-8f2c", "name": "Titan'"'"'s turn", "kind": "turn", "pid": 5310, "ref": "task-5cc0e461"}'
curl -X POST -H "Content-Type: application/json" http://127.0.0.1:4748/v1/runs \
  -d '{"id": "turn-8f2c", "exitCode": 0}'
```

| Field | Meaning |
| --- | --- |
| `id` | yours, up to 200 letters. A call that says the same again changes nothing, so you can repeat it when you are not sure it arrived |
| `name` | what people see; needed when it starts |
| `kind`, `ref` | yours; the program keeps and answers them, and never reads them |
| `pid` | the process to measure, with everything it started. Without it only the times are kept |
| `state` | `running` or `ended`. A call that says `ended`, or carries `end` or `exitCode`, ends the run |
| `start`, `end` | the times; without them it is now. A run that is over can be sent later in one call with both. A run lasts at most a year |
| `exitCode` | what it ended with; `null` when nobody said |
| `cores` | `average` and `most`, in full cores |
| `memory` | `averageBytes` and `mostBytes`; memory that several processes share counts in each of them on Linux and Windows |

A run whose process is gone ends by itself after a minute, at the time it was last seen. Processes are looked at every five seconds and at the start and the end of a run, and only while one with a `pid` goes on. On a Mac and on Linux the time of children that are already gone counts, which is most of a build; on Windows it does not. At most 1,000 runs can go on at once.

## Wait for room

`othrys-vitals when -- <command>` starts heavy work when the computer has room for it, first come, first served:

```sh
othrys-vitals when --cpu 4 --memory 6G --disk 20G --name "Browser tests" -- pnpm test
```

```text
runs     12 min    Android build  (run-5310-1766635200000)
1        4 min     Browser tests, waits for 6.0 GB of memory  (run-5342-1766635680000)
2        20 s      Lint, waits for 4 free cores  (run-5377-1766635900000)
```

The command is a child of `when`, with its output and its exit code, and is kept as a run. It gets no input unless you add `--stdin`, because a job that stops at a question would hold its room for nothing. `--now` starts it without waiting, and `--name`, `--kind` and `--ref` are those of `run`. Start it with `nice` if it should make way for the rest of the computer.

**What a job needs.** Free is what the computer has, less what other programs use now and what the started jobs were promised, or use if that is more. What you do not say is the highest of the last three runs with the same name in 14 days: the average cores and the most memory. Without such a run, or when a job wants all the computer has or more, it takes its turn and nothing runs beside it.

**Order.** A later job starts earlier only when it fits and those before it do not, and nobody is passed more than five times.

**Change it.** Everything works on a job that still waits:

| Command | `action` for `PUT /v1/line` | What it does |
| --- | --- | --- |
| `line start <id>` | `startNow` | starts it whether there is room or not |
| `line front <id>` | `toFront` | moves it to the front |
| `line before <id> <other id>` | `moveBefore`, with the other id in `before` | moves it before another waiting job |
| `line remove <id>` | `remove` | takes it out. Its command does not run, and its `when` says so and ends with 75 |

```sh
curl -X PUT -H "Content-Type: application/json" http://127.0.0.1:4748/v1/line \
  -d '{"id": "run-5377-1766635900000", "action": "toFront"}'
```

**The line delays work; it never forbids it.**

| When | What happens |
| --- | --- |
| Other programs keep the computer busy and no job of the line runs | the first job starts after ten minutes all the same |
| A started job uses less than a twentieth of a core for ten minutes | its promise stops counting and only what it uses does, until it works again |
| Nothing has started for half an hour and jobs wait | `line` shows it as a problem, and `GET /v1/line` in `stuckSince` |
| `when` is ended while it waits | its place is free within seconds |
| `when` is ended while its command runs | the command gets the signal, too. After a `kill -9` it goes on as any other program |
| `serve` stops | running commands do not notice. A waiting job gives it 15 seconds to come back; then the first one starts by itself with one line about it, and each one behind it a minute later |
| `serve` comes back | the jobs that still wait stand in the line as before, also when its file was damaged |

Another program can use the line without `when`: send the job to `POST /v1/line` and repeat the same call every five seconds with the `position` of the last answer. When `state` is `running`, start the work, tell `POST /v1/runs` that a run with this `id` started, and later that it ended, which gives the room back. A job that does not ask for half a minute loses its place.

| Field | Meaning |
| --- | --- |
| `id`, `name`, `kind`, `ref` | as in a run; the `id` has only letters, digits, dots, dashes and underscores |
| `pid` | the process that waits. When it is gone, so is its place |
| `cores`, `memoryBytes`, `diskBytes` | what it needs. The disk is the one with your home folder. Nobody measures what a job writes there, so its promise counts in full until it ends or hangs |
| `now` | `true` starts it at once |
| `state` | `waiting` or `running`; `removed` when somebody took it out, so its work must not start |
| `since`, `start` | when it came and when it could start |
| `position` | its place among those that wait, from 1 |
| `waitsFor` | `memory`, `cores`, `disk` or `turn` |
| `alone` | why nothing runs beside it: `unknownNeeds` or `allThereIs`; otherwise `null` |

## The JSON

`othrys-vitals --json` and `GET /v1/now` answer the same:

```json
{
  "version": "0.1.0",
  "at": "2026-12-24T18:45:00Z",
  "name": "Homelab",
  "computer": "laptop",
  "system": "Linux (Ubuntu 24.04)",
  "cores": { "total": 8, "inUse": 2.7, "unit": "threads", "each": [0.35, 0.29, 0.33, 0.35, 0.32, 0.36, 0.31, 0.39] },
  "heat": { "celsius": 79.0, "limitCelsius": 94.0, "state": "normal", "hotSince": null },
  "memory": { "totalBytes": 33515896832, "usedBytes": 6637051904 },
  "disk": { "totalBytes": 451504619520, "usedBytes": 237186154496, "nearlyFullSince": null },
  "battery": { "percent": 100, "pluggedIn": true },
  "self": { "since": "2026-12-24T08:00:00Z", "cores": 0.0015, "memoryBytes": 12582912, "writtenBytesPerDay": 6291456 }
}
```

| Field | Meaning |
| --- | --- |
| `version` | the version of the program that answered |
| `at` | when it was read, in UTC |
| `name`, `computer` | the name to show, and the one the computer gives itself; a rename changes only the first |
| `cores.inUse` | the use of every core added up: 2.7 is the work of 2.7 full cores |
| `cores.unit` | `threads` when the processor runs two threads on each core, since the system then counts threads |
| `cores.each` | the use of each one, from 0 to 1 |
| `heat.celsius` | the hottest processor sensor, as the average of the reading: one second for the command, the last minute from `serve` |
| `heat.limitCelsius` | where the processor starts slowing itself down |
| `heat.state` | the computer's own word: `normal`, `warm` or `hot` |
| `heat.hotSince` | while it is hot, the first minute of it that `serve` saw |
| `memory`, `disk` | bytes in all and bytes in use; the disk is the one with the home folder, and what is not in use is what you can still write |
| `disk.nearlyFullSince` | since when 85% or more of the disk is in use, also over a restart; `null` while there is room, and again below 83% |
| `battery.pluggedIn` | `false` while the computer runs on its battery |
| `self` | what `serve` itself has used since it started: processor time as a share of one core, memory now, and the bytes it writes in a day at this pace. The command asks the `serve` on port 4748 and says `null` when none answers |

`day`, `history`, `GET /v1/day` and `GET /v1/history` answer `version`, `name`, `computer`, `from`, `to` and `minutes`: one entry for each minute, with `at` (when it began), `cores` (`total` and `inUse`), `heat`, `memory`, `disk` and `battery`. `busiest` names up to five programs that used the most cores in that minute, such as `[{ "name": "node", "cores": 3.2 }]`. Processes of one program count together, and children that came and went within the minute count for the program that started them. Only names are kept, never arguments or paths. It is `null` for the first minute after a start or a pause, which has nothing to compare with.

**A minute that is missing was not watched**, because the computer slept or the program was off. Draw a gap there, not a line.

### A long span as few points

A month has 43,200 minutes, more than any screen can draw. With `points=300` (`--points 300 --json`) a history answers `points` instead of `minutes`: at most 300 entries, or up to 2,000 if you ask for them.

```json
{
  "points": [
    {
      "at": "2026-12-24T19:05:00Z",
      "minutes": 5,
      "cores": { "total": 15, "inUse": 7.5, "most": 10.2 },
      "heat": { "celsius": 92.9, "mostCelsius": 101.0, "hotMinutes": 2 },
      "memory": { "totalBytes": 51539607552, "usedBytes": 35060170752 },
      "disk": { "totalBytes": 994610155520, "usedBytes": 780971494848 }
    }
  ],
  "hottest": { "at": "2026-12-24T19:09:00Z", "celsius": 101.0 },
  "hot": { "times": 1, "minutes": 14, "first": "2026-12-24T19:08:00Z" },
  "since": "2026-12-24T19:03:00Z"
}
```

Points lie on an even grid that starts at `from`, and each covers the same number of whole minutes. `minutes` says how many of them were watched; a stretch that nobody watched has no point. `inUse`, `celsius` and the memory in use are averages of the minutes in it, `most` and `mostCelsius` the highest minute, and `disk` is the last one. `hotMinutes` is `null` when the computer has no word for heat.

`hottest` and `hot` count every minute of the span, so they do not depend on how many points you ask for. `times` is how often heat began, and a pause begins a new time. `since` is the first minute this computer has at all.

**Days older than 30** are kept for ever as one line for each hour, with the same fields as a point; battery and program names end with the minutes. They are in `points` and in the table of `history`, but not in `minutes`. A span that reaches one of these days has points of at least an hour, on whole hours; `hottest.at` and `hot.first` then name the hour, and hours in a row that were hot count as one time. `keepMinutesDays` in the settings changes the 30.

What the computer does not say is `null`. A later version may add fields. Renaming or removing one means new addresses under `/v2`, so what you build on `/v1` keeps working.

## Ask it over HTTP

`othrys-vitals serve` listens on `http://127.0.0.1:4748` and prints its address as one JSON line. `--port` picks another port, and `--port 0` any free one.

| Address | Answer |
| --- | --- |
| `GET /` | the program, its version, what it uses itself (`self`), `sharedAt` with the addresses your other computers can ask, and these addresses |
| `GET /v1/now` | the last minute; core use is from the last five seconds |
| `GET /v1/day` | the last 24 hours |
| `GET /v1/history?from=<time>&to=<time>` | any span; without `to` until now; with `&points=<number>` as at most so many points |
| `GET /v1/runs?from=<time>&to=<time>` | `runs` that touch the span, the newest start first; without times the last 24 hours; with `&limit=<number>` at most so many, up to 1,000 |
| `POST /v1/runs` | takes one call about a run and answers the run |
| `GET /v1/line` | `running` and `waiting` jobs of the line in their order, and `stuckSince` |
| `POST /v1/line` | takes a job that wants to start and answers how it stands |
| `PUT /v1/line` | changes a waiting job and answers the line |
| `PUT /v1/name` | takes `{"name": "Homelab"}` and answers `name` and `computer`; `null` or an empty name goes back to the computer's own |

```sh
curl http://127.0.0.1:4748/v1/now
curl "http://127.0.0.1:4748/v1/history?from=2026-12-24T15:00:00Z&to=2026-12-24T16:00:00Z"
curl -X PUT -H "Content-Type: application/json" -d '{"name": "Homelab"}' http://127.0.0.1:4748/v1/name
```

Times are written like `2026-12-24T15:00:00Z`. When `limit` leaves out runs, `older` in the answer says where to go on: ask the same span again with `&before=` and that text, encoded for an address. It is `null` when nothing older is left. A refused request answers `{"error": "..."}` with a status of 400 or more.

### From another computer

The program listens on its own computer only. With [Tailscale](https://tailscale.com) your other computers can ask it, too:

```console
$ othrys-vitals share
Your other computers on Tailscale can ask this one at http://100.101.102.103:4748
Everybody your tailnet lets reach this port can read, rename and change the waiting line. Stop it with: othrys-vitals share --off
```

It needs no admin rights and is remembered, also by a later `install`; `install --share` does both, and `uninstall` ends it. The program then listens on the addresses of Tailscale's own network interface and on no other, so your home network gets no answer. When Tailscale starts later or gets another address, it follows within seconds. The name of the computer in your tailnet works in place of the address. The address starts with `http`, because Tailscale already encrypts everything on the way.

When something else uses the port on that address, often `tailscale serve`, the log says so once and sharing begins as soon as the port is free. Passing the port on with `tailscale serve --bg --https=4748 4748` still works, too.

**Who can do what.** There is no password. Every program on the computer can read, rename and change the line. Once you share it, so can everybody your tailnet lets reach that port, which your Tailscale access rules decide. From another computer, anybody it lets in can rename the computer, and can start, move and remove jobs that already wait in the line; the log says that such a change came from another computer. Nobody can add a job or say what runs from there: only programs on the computer itself do, so no other computer decides which command runs. What counts is the address a call comes from, not what it says about itself, and a caller that is neither on the computer nor in a tailnet gets no answer to anything. Web pages can do neither: the program refuses every request a browser sends for a page, and every request that reached it through a domain other than `.ts.net`.

## When a computer is hot

The program repeats what the computer says and never compares the degrees with a number of its own.

| Computer | Degrees | Hot |
| --- | --- | --- |
| Mac | the Mac's sensor chip | macOS calls its thermal state `serious` or `critical`: fans run at full speed and the Mac may be slower. `fair` is `warm`: fans may be heard |
| Linux on Intel | `coretemp` | the processor slowed itself down because of heat for at least a tenth of the time, or stays at its own limit |
| Linux on AMD | `k10temp`: the real temperature on Ryzen and newer. Older processors only offer the value their fans follow | no word, so `null` |
| Linux on ARM | the processor's thermal zone | the system holds the processor back to cool it |
| Windows | none: reading them needs admin rights and a driver deep in the system | no word, so `null` |
| Virtual machine | usually none | usually no word |

## What it saves

Everything is in `~/.othrys-vitals`, or in the folder `OTHRYS_VITALS_HOME` names. Only your user can open it. Deleting the folder loses nothing but the history and the name.

| File | Holds | Limit |
| --- | --- | --- |
| `history/<day>.jsonl` | one line for each minute watched from its start to its end, in one file for each UTC day | today and the 30 days before it, or as many as `keepMinutesDays` in the settings says; about 0.6 MB a day |
| `hours/<day>.jsonl` | the older days, with one line for each hour | kept for ever; about 5 KB a day |
| `logs/<day>.jsonl` | what the program did, in one file for each UTC day | today and the 7 days before it; a day takes every line up to 2 MB, then only warnings and errors up to 4 MB |
| `runs/<day>.jsonl`, `runs/active.json` | what ran, in the file of each UTC day it touched, and what runs now | kept for ever; about 0.4 KB a run |
| `line.json` | the jobs that wait, in their order, and those that started, with what each was promised | up to 1,000 jobs |
| `disk-nearly-full-since` | since when the disk is nearly full | only while it is |
| `shared` | nothing; it is there while the computer is shared | |
| `name` | the name you gave the computer | 60 characters on one line |
| `settings.json` | your settings, such as `{"keepMinutesDays": 90, "busiestPrograms": false}`; you write it. `keepMinutesDays` counts when `serve` starts and when a day begins, `busiestPrograms` from the next minute on | |

## What it logs

`othrys-vitals logs` prints one JSON line for each thing the program did, oldest first, in the form that [Othrys sets for programs of their own](https://github.com/leonardourci/othrys/blob/main/docs/logging.md#a-program-of-its-own). A line never holds a name you gave the computer, what somebody typed or an error's text.

| `operation` | When |
| --- | --- |
| `vitals.start` | `serve` began, with its version in `name`, or could not begin, with a `code` such as `IO_ADDRINUSE` |
| `vitals.stop` | `serve` was told to stop; `ms` is how long it ran |
| `vitals.hot`, `vitals.cool` | the first hot minute, and the first one after it; `ms` is how long it was hot |
| `vitals.disk` | 85% or more of the disk is in use (`nearly-full`), or there is `room` again; an error when that could not be saved |
| `vitals.sensor` | `cores`, `degrees` or `heat` in `name`; the `action` is `lost` when it stopped answering and `back` when it answers again |
| `vitals.rename` | somebody named the computer (`set`) or went back to its own name (`reset`) |
| `vitals.request` | a request was refused, with a `code` such as `HTTP_404`, or took more than a second (`slow`) |
| `vitals.runs` | what ran could not be saved. Runs themselves get no line, because they have their own record |
| `vitals.line` | a job of the line, named by its `id` in `correlationId`. `wait` comes once for each thing it waited for, in `name`: `memory`, `cores`, `disk` or `turn`. `start` says why in `name`: `room`, `now` or `waited_long_enough`, and in `ms` how long it waited. `gone` and `silent` gave a place back, `start_now`, `to_front`, `move_before` and `remove` are changes, with `this_computer` or `another_computer` in `name`. `idle` and `works_again` are a job that hangs, `stuck` and `back` the whole line, and `read`, `save` and `saved` its file |
| `vitals.share` | it answers on Tailscale (`on`), Tailscale is gone (`away`) or sharing ended (`off`); an error with a `code` such as `IO_ADDRINUSE` when it could not listen there |
| `vitals.sample` | reading the computer took more than a second (`slow`) |
| `vitals.history`, `vitals.cleanup` | a minute could not be saved, or old days not deleted; `back` when it works again |

The same warning again within a minute is only counted, and the next one carries the number in `repeatCount`.

```sh
othrys-vitals logs | jq -c 'select(.level != "info")'
```

## Limits

- Tried on a MacBook Pro with an M5 Pro and on an Intel laptop with Ubuntu. Intel Macs, AMD and ARM follow the documentation and have not been tried on a real computer.
- Apple does not document its sensor chip, so a new macOS can take the degrees away. The word for heat does not depend on it.
- A Mac does not say at how many degrees it slows down, so `limitCelsius` is `null` there.
- In a container it shows the whole computer, not the container's share. Docker hides the slowdown count, so `heat.state` is `null` there on Intel.
- On Windows only the build, the tests and the install on GitHub's machines have been tried, not a real computer at a desk. With more than 64 processors, which Windows splits into groups, it may show only some of them.

## Build and test

Rust is all you need. `rust-toolchain.toml` names the version.

```sh
cargo build --release   # target/release/othrys-vitals, under one megabyte
cargo test
```

The tests replay readings recorded on real computers, in `tests/recorded/`. The laptop's files are the output of `grep -H .` on the kernel's files, so another computer is added the same way. `tests/recorded/answers/` holds real answers of this program for others to test against, and a test here fails when an answer loses or gains a field.

Othrys and this program are licensed under Apache-2.0. Memory and disk come from [sysinfo](https://github.com/GuillaumeGomez/sysinfo) (MIT), the HTTP server is [tiny_http](https://github.com/tiny-http/tiny-http) (MIT or Apache-2.0).
