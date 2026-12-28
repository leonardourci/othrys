## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

- Runner trials require builds that support HTTP and runner Unix sockets; historical TCP-only builds are refused.

## For agents

- `pnpm trial-guarded-copy --serve <copy> --build <dist> --runners` runs recorded stand-ins on macOS; use `--restart <copy> --build <dist>` and `--stop <copy>` for guarded restarts and cleanup.

## Internal

- **Guarded runner trials.** Permission probes run before each start, and macOS CI covers held turns, failed starts and cleanup.
