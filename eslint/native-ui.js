const MESSAGE = 'Use Othrys components instead of native UI.'

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { native: MESSAGE },
  },
  create(context) {
    return {
      // eslint-disable-next-line othrys/object-params -- ESLint owns visitor signatures.
      JSXOpeningElement(node) {
        const type = node.attributes.find(attribute => attribute.type === 'JSXAttribute'
          && attribute.name.name === 'type')
        const value = type?.value?.type === 'JSXExpressionContainer'
          ? type.value.expression : type?.value
        const input = node.name.name === 'input' || node.name.name === 'NativeInput'
        const nativePicker = input && value?.type === 'Literal'
          && [
            'date',
            'datetime-local',
            'month',
            'week',
            'time',
            'color',
          ].includes(value.value)

        if (node.name.name === 'select' || nativePicker) {
          context.report({
            node,
            messageId: 'native',
          })
        }
      },
      // eslint-disable-next-line othrys/object-params -- ESLint owns visitor signatures.
      ImportDeclaration(node) {
        if (/^@capacitor\/(dialog|toast|action-sheet)$/.test(node.source.value)
          || node.source.value === 'electron') {
          context.report({
            node,
            messageId: 'native',
          })
        }
      },
    }
  },
}
