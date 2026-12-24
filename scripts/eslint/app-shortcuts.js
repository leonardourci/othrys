const MODIFIERS = new Set([
  'metaKey',
  'ctrlKey',
  'altKey',
])
const SHORTCUT_KEY = /^(?:\S|Key[A-Z]|Digit\d)$/
const EDITING_KEY = /^(?:[zy]|Key[ZY])$/i

const joined = ({
  node,
  operator,
}) => node.type === 'LogicalExpression' && node.operator === operator
  ? [
    ...joined({
      node: node.left,
      operator,
    }),
    ...joined({
      node: node.right,
      operator,
    }),
  ]
  : [node]

const modifier = ({ node }) => joined({
  node,
  operator: '||',
}).some(part => part.type === 'MemberExpression' && MODIFIERS.has(part.property.name))

const keyMember = ({ node }) => {
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    return keyMember({ node: node.callee.object })
  }

  return node.type === 'MemberExpression' && (node.property.name === 'key' || node.property.name === 'code')
}

const shortcutKey = ({ node }) => node.type === 'BinaryExpression'
  && (node.operator === '===' || node.operator === '==')
  && [
    node.left,
    node.right,
  ].some(side => keyMember({ node: side }))
  && [
    node.left,
    node.right,
  ].some(side => side.type === 'Literal' && typeof side.value === 'string' && SHORTCUT_KEY.test(side.value)
    && !EDITING_KEY.test(side.value))

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { shortcut: 'Declare app shortcuts in apps/web/src/shared/shortcuts.ts and match them with matchesShortcut or useShortcut.' },
  },
  create(context) {
    return {
      'LogicalExpression[operator="&&"]': ({
        parent,
        loc,
        left,
        right,
      }) => {
        const nested = parent.type === 'LogicalExpression' && parent.operator === '&&'

        if (nested) {
          return
        }

        const parts = [
          left,
          right,
        ].flatMap(node => joined({
          node,
          operator: '&&',
        }))
        const modified = parts.some(part => modifier({ node: part }))

        if (modified && parts.some(part => shortcutKey({ node: part }))) {
          context.report({
            loc,
            messageId: 'shortcut',
          })
        }
      },
    }
  },
}
