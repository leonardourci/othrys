import changedLines from './changed-lines.js'

const changedByCwd = new Map()

const changedFor = ({ cwd }) => {
  if (!changedByCwd.has(cwd)) {
    changedByCwd.set(
      cwd,
      changedLines({
        cwd,
        folder: 'tests/',
      }),
    )
  }

  return changedByCwd.get(cwd)
}

// Older tests change only where a branch edits them, so each restriction reports only on added or changed lines.
export default {
  meta: {
    type: 'problem',
    schema: [{ type: 'array' }],
  },
  create(context) {
    const lines = changedFor({ cwd: context.cwd }).get(context.filename)

    if (!lines) {
      return {}
    }

    const touched = ({ loc }) => lines === 'all' || [
      loc.start.line,
      loc.end.line,
    ].some(line => lines.has(line))

    return Object.fromEntries(context.options[0].map(({
      selector,
      message,
    }) => [
      selector,
      ({ loc }) => {
        if (touched({ loc })) {
          context.report({
            loc,
            message,
          })
        }
      },
    ]))
  },
}
