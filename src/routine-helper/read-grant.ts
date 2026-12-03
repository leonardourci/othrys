import { permissionCommand } from '#workers/permission-rules.ts'
import type { PermissionRequest } from '#workers/model.ts'
import type { PermissionDecision } from '#workers/provider.ts'

const quotePath = ({ path }: { path: string }) => `'${path.replace(
  /'/g,
  "'\\''",
)}'`

const CAT_PREFIX = 'cat -- '

export const readCommand = ({ path }: { path: string }) => CAT_PREFIX + quotePath({ path })

const SINGLE_FILE_READ_PREFIXES = [
  /^sed -n '[1-9][0-9]*,[1-9][0-9]*p' $/,
  /^tail -n \+?[0-9]+ -- $/,
  /^grep(?: -[nicvwoFE]+| -[mABC] [0-9]+)* -e '[^']*' -- $/,
]

export const READ_FORMS = "tail -n <N> -- '<path>' (or -n +<N> to start at line N) and grep -e '<pattern>' -- '<path>'. Before -e, grep accepts -n, -i, -c, -v, -w, -o, either -F or -E, and numeric options -m <N>, -A <N>, -B <N> and -C <N>. Use one single-quoted pattern without embedded quotes and one single-quoted granted path, and run each read as its own command, without pipes, ; or redirection"

export function readGrant({
  paths,
  tool,
  input,
}: Pick<PermissionRequest, 'tool' | 'input'> & { paths: string[] }): PermissionDecision {
  const command = permissionCommand({
    tool,
    input,
  })
  const read = (tool === 'Read' && typeof input.file_path === 'string' && paths.includes(input.file_path))
    || paths.some(path => {
      const file = quotePath({ path })

      if (!command?.endsWith(file)) {
        return false
      }

      const prefix = command.slice(
        0,
        -file.length,
      )

      return prefix === CAT_PREFIX || SINGLE_FILE_READ_PREFIXES.some(form => form.test(prefix))
    })

  return read ? { behavior: 'allow' } : {
    behavior: 'deny',
    message: 'Only the supplied record and transcript files may be read.',
  }
}
