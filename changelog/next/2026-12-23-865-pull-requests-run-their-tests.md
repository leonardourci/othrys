## New

Nothing.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

Nothing.

## Internal

- **Pull requests run only their own tests.** CI runs a pull request's changed test files, the tests `tests/scope.json` maps to each folder it touches and a short set of basics; shared code, an unmapped file and every push to `main` still run everything. Lint fails, naming the path, when a `server/` or `ui/src/` folder or a test file has no entry.
