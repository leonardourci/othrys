const quotePath = ({ path }: { path: string }) => `'${path.replace(
  /'/g,
  "'\\''",
)}'`

const CAT_PREFIX = 'cat -- '

export const readCommand = ({ path }: { path: string }) => CAT_PREFIX + quotePath({ path })

export const READ_FORMS = "tail -n <N> -- '<path>' (or -n +<N> to start at line N) and grep -e '<pattern>' -- '<path>'. Before -e, grep accepts -n, -i, -c, -v, -w, -o, either -F or -E, and numeric options -m <N>, -A <N>, -B <N> and -C <N>. Use one single-quoted pattern without embedded quotes and one single-quoted granted path, and run each read as its own command, without pipes, ; or redirection"
