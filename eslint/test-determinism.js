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

    const touched = ({ loc }) => lines === 'all' || [...lines].some(line =>
      line >= loc.start.line && line <= loc.end.line)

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
