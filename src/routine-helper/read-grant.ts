import { permissionCommand } from '#workers/permission-rules.ts'
import type { PermissionRequest } from '#workers/model.ts'
import type { PermissionDecision } from '#workers/provider.ts'

const quoted = ({ path }: { path: string }) => `'${path.replace(
  /'/g,
  "'\\''",
)}'`

export const readCommand = ({ path }: { path: string }) => `cat -- ${quoted({ path })}`

// Each form must be followed by exactly one granted path; a single-quoted grep pattern cannot hold a quote, so nothing escapes it.
const READ_PREFIXES = [
  /^sed -n '[1-9][0-9]*,[1-9][0-9]*p' $/,
  /^tail -n \+?[0-9]+ -- $/,
  /^grep(?: -[nicvwFE]+| -[mABC] [0-9]+)* -e '[^']*' -- $/,
]

export const READ_FORMS = "tail -n <N> -- '<path>' and grep [-nicvwFE] [-m|-A|-B|-C <N>] -e '<pattern>' -- '<path>'"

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
      const file = quoted({ path })

      if (command === readCommand({ path })) {
        return true
      }

      if (!command?.endsWith(file)) {
        return false
      }

      const prefix = command.slice(
        0,
        -file.length,
      )

      return READ_PREFIXES.some(form => form.test(prefix))
    })

  return read ? { behavior: 'allow' } : {
    behavior: 'deny',
    message: 'Only the supplied record and transcript files may be read.',
  }
}
