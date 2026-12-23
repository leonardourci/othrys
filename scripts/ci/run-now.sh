#!/bin/sh
# deslop passes "<task> -- <command>"; formatting takes a second, so it skips the machine's queue for heavy jobs.
shift 2
exec "$@"
