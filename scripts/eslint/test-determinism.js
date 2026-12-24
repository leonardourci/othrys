import changedLines from './changed-lines.js'

export default {
  meta: {
    type: 'problem',
    schema: [{ type: 'array' }],
  },
  create(context) {
    const lines = changedLines({ file: context.filename })

    if (lines !== 'all' && lines.size === 0) {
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
