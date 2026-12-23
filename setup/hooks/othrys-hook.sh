#!/bin/sh
# Hooks always exit 0 so reporting never blocks the agent. Only SessionStart prints: the
# Titan's summary for this folder, on the saved stdout (fd 3). Everything else stays silent.
exec 3>&1 >/dev/null 2>&1
# Bytes, not characters: tr and grep must not stop at invalid UTF-8 in a payload.
export LC_ALL=C
set -f

harness=$1
event=$2
context=${3:-}
case $harness in claude | codex) ;; *) exit 0 ;; esac
case $event in '' | *[!A-Za-z]*) exit 0 ;; esac
# Othrys follows the sessions it runs through their own stream, all but the pull requests they open.
[ -z "${OTHRYS_HOSTED:-}" ] || [ "$event" = PostToolUse ] || exit 0

flatten() { tr '\n\r' '  '; }
payload() { flatten; }
if [ "$event" = PostToolUse ]; then
  created=$(flatten | grep -E 'pr +create') || exit 0
  payload() { printf '%s' "$created"; }
fi

home=${0%/*}
home=${home%/hooks}
case ${OTHRYS_HOME:-} in /*) home=$OTHRYS_HOME ;; esac
titan_name=${OTHRYS_TITAN:-default}
case $titan_name in [!A-Za-z0-9]* | *[!A-Za-z0-9._-]*) exit 0 ;; esac
task=
worker_task=${OTHRYS_TASK:-}
case $worker_task in '' | *[!A-Za-z0-9._:\$-]*) ;; *) task="\"task\":\"$worker_task\"," ;; esac

terminal=
fact() {
  case $2 in '' | -* | *[!A-Za-z0-9_./:%,@+=-]*) return ;; esac
  terminal="$terminal${terminal:+,}\"$1\":\"$2\""
}
case $event in
SessionStart | UserPromptSubmit)
  # Stop at the first non-shell ancestor. A headless harness must not borrow a
  # terminal from an unrelated ancestor further up the process tree.
  pid=$PPID
  for _ in 1 2 3 4; do
    # shellcheck disable=SC2046
    set -- $(ps -o ppid= -o tty= -o comm= -p "$pid")
    [ $# -ge 3 ] || break
    case ${3##*/} in
    sh | bash | zsh | dash | -*) ;;
    *)
      case $2 in '?' | '??' | '-') break ;; esac
      fact tty "/dev/$2"
      fact pid "$pid"
      break
      ;;
    esac
    [ "$1" -gt 1 ] || break
    pid=$1
  done
  fact program "${TERM_PROGRAM:-}"
  [ -z "${TMUX:-}" ] || fact tmux "${TMUX%%,*}"
  fact tmuxPane "${TMUX_PANE:-}"
  fact herdrSession "${HERDR_SESSION:-}"
  fact herdrPane "${HERDR_PANE_ID:-}"
  ;;
esac
[ -z "$terminal" ] || terminal="\"terminal\":{$terminal},"

run_node() { "${OTHRYS_NODE:-node}" "$@"; }

# A date without %N, as on macOS before 15, answers something other than digits.
hook_clock=$(date -u '+%s %Y-%m-%dT%H:%M:%S %N')
# shellcheck disable=SC2016
case ${hook_clock##* } in
'' | *[!0-9]*) hook_clock=$(run_node -e 'const now = Date.now(); console.log(`${Math.floor(now / 1000)} ${new Date(now).toISOString().slice(0, 19)} ${String(now % 1000).padStart(3, "0")}`)') || hook_clock=$(date -u '+%s %Y-%m-%dT%H:%M:%S 000') ;;
esac
read -r hook_seconds hook_at hook_fraction <<EOF
$hook_clock
EOF
hook_milliseconds=$(printf '%.3s' "$hook_fraction")
hook_at=$hook_at.${hook_milliseconds}Z
id="hook-$hook_seconds$hook_milliseconds-$$"
titan_dir=$home/titans/$titan_name
# An unknown Titan id is dropped instead of starting a new Titan; only the default one is made on first use.
[ -d "$titan_dir" ] || [ "$titan_name" = default ] || exit 0
spool=$titan_dir/spool
[ -d "$spool" ] || mkdir -p "$spool" || exit 0
# The writer orders the completed files by write time, even when process ids wrap.
name=$(printf '%012d%s-%010d' "$hook_seconds" "$hook_milliseconds" $$)-$id.json
tmp=$spool/.tmp-$name

# The payload streams into the line without the shell holding it. JSON strings cannot hold raw newlines, so
# flattening keeps the payload valid on one line.
{
  printf '{"v":1,"id":"%s","at":"%s","harness":"%s","event":"%s",%s%s"payload":' "$id" "$hook_at" "$harness" "$event" "$terminal" "$task"
  payload
  printf '}\n'
} >"$tmp" || exit 0

if ! grep -q '"payload": *[^ }]' "$tmp"; then
  printf '{"v":1,"id":"%s","at":"%s","harness":"%s","event":"%s",%s%s"payload":null}\n' "$id" "$hook_at" "$harness" "$event" "$terminal" "$task" >"$tmp" || exit 0
fi

summary=
if [ "$event" = SessionStart ] && [ -z "$task" ] && [ -e "$context" ]; then
  summary=yes
  # The server may take the report as soon as it is published; this keeps it readable here.
  exec 4<"$tmp"
fi

mv "$tmp" "$spool/$name" || exit 0

if [ -n "$summary" ]; then
  set --
  case $context in *.ts) set -- --conditions=source ;; esac
  # shellcheck disable=SC2016
  summary=$(OTHRYS_HOME=$home run_node "$@" -e '
    const { readFileSync, statSync } = require("node:fs")
    const { join } = require("node:path")
    const [context] = process.argv.slice(1)
    const activeBuild = () => {
      try { return JSON.parse(readFileSync(join(context, "dist/active-build.json"), "utf8")).directory } catch { return "dist" }
    }
    if (JSON.parse(readFileSync(0, "utf8")).payload?.source !== "resume") {
      const script = statSync(context).isDirectory() ? join(context, activeBuild(), "setup/hook-context.js") : context
      import(require("node:url").pathToFileURL(script).href)
    }' "$context" "$titan_name" <&4 2>/dev/null) || summary=
  [ -z "$summary" ] || printf '%s\n' "$summary" >&3
fi
exit 0
