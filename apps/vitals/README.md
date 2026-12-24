# othrys-vitals

Says how a computer is doing: cores in use, heat, memory, disk and battery. It is one small program without a window. It only reads, needs no admin rights and uses nothing from Othrys.

## Use it

```sh
othrys-vitals          # the same as othrys-vitals now
othrys-vitals --json   # the same as JSON
```

```text
Leonardos-MacBook-Pro
Cores    5 of 15 in use
Heat     74 °C, normal
Memory   31 of 48 GB in use
Disk     612 of 995 GB in use
Battery  82%, plugged in
```

The answer takes about a second, because core use is measured between two moments.

## The JSON

```json
{
  "version": "0.1.0",
  "at": "2026-12-24T18:45:00Z",
  "computer": "laptop",
  "system": "Linux (Ubuntu 24.04)",
  "cores": { "total": 8, "inUse": 2.7, "unit": "threads", "each": [0.35, 0.29, 0.33, 0.35, 0.32, 0.36, 0.31, 0.39] },
  "heat": { "celsius": 79.0, "limitCelsius": 94.0, "state": "normal" },
  "memory": { "totalBytes": 33515896832, "usedBytes": 6637051904 },
  "disk": { "totalBytes": 451504619520, "usedBytes": 237186154496 },
  "battery": { "percent": 100, "pluggedIn": true }
}
```

| Field | Meaning |
| --- | --- |
| `version` | the version of the program that answered |
| `at` | when it was read, in UTC |
| `cores.inUse` | the use of every core added up: 2.7 is the work of 2.7 full cores |
| `cores.unit` | `threads` when the processor runs two threads on each core, since the system then counts threads |
| `cores.each` | the use of each one, from 0 to 1 |
| `heat.celsius` | the hottest processor sensor |
| `heat.limitCelsius` | where the processor starts slowing itself down |
| `heat.state` | the computer's own word: `normal`, `warm` or `hot` |
| `memory`, `disk` | bytes in all and bytes in use; the disk is the one with the home folder, and what is not in use is what you can still write |
| `battery.pluggedIn` | `false` while the computer runs on its battery |

What the computer does not say is `null`. A later version may add fields. Renaming or removing one needs a second version of this format, so what you build on it keeps working.

## When a computer is hot

The program repeats what the computer says and never compares the degrees with a number of its own.

| Computer | Degrees | Hot |
| --- | --- | --- |
| Mac | the Mac's sensor chip | macOS calls its thermal state `serious` or `critical`: fans run at full speed and the Mac may be slower. `fair` is `warm`: fans may be heard |
| Linux on Intel | `coretemp` | the processor slowed itself down because of heat for at least a tenth of the time, or stays at its own limit |
| Linux on AMD | `k10temp`: the real temperature on Ryzen and newer. Older processors only offer the value their fans follow | no word, so `null` |
| Linux on ARM | the processor's thermal zone | the system holds the processor back to cool it |
| Virtual machine | usually none | usually no word |

## Limits

- Tried on a MacBook Pro with an M5 Pro and on an Intel laptop with Ubuntu. Intel Macs, AMD and ARM follow the documentation and have not been tried on a real computer.
- Apple does not document its sensor chip, so a new macOS can take the degrees away. The word for heat does not depend on it.
- A Mac does not say at how many degrees it slows down, so `limitCelsius` is `null` there.
- In a container it shows the whole computer, not the container's share. Docker hides the slowdown count, so `heat.state` is `null` there on Intel.

## Build and test

Rust is all you need. `rust-toolchain.toml` names the version.

```sh
cargo build --release   # target/release/othrys-vitals, under half a megabyte
cargo test
```

The tests replay readings recorded on real computers, in `tests/recorded/`. The laptop's files are the output of `grep -H .` on the kernel's files, so another computer is added the same way.

Othrys and this program are licensed under Apache-2.0. Memory and disk come from [sysinfo](https://github.com/GuillaumeGomez/sysinfo) (MIT).
