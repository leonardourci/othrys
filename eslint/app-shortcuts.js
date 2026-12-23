const MODIFIERS = new Set([
  'metaKey',
  'ctrlKey',
  'altKey',
])
const SHORTCUT_KEY = /^(?:\S|Key[A-Z]|Digit\d)$/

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

const shortcutKey = ({ node }) => node.type === 'BinaryExpression'
  && (node.operator === '===' || node.operator === '==')
  && [
    node.left,
    node.right,
  ].some(side => side.type === 'Literal' && typeof side.value === 'string' && SHORTCUT_KEY.test(side.value))

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { shortcut: 'Declare app shortcuts in ui/src/shared/shortcuts.ts and match them with matchesShortcut or useShortcut.' },
  },
  create(context) {
    return {
      // eslint-disable-next-line othrys/object-params -- ESLint visitor signature.
      'LogicalExpression[operator="&&"]'(expression) {
        const {
          parent,
          loc,
        } = expression
        const nested = parent.type === 'LogicalExpression' && parent.operator === '&&'

        if (nested) {
          return
        }

        const parts = joined({
          node: expression,
          operator: '&&',
        })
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
