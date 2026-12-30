const PRESENTATION = /^set(?:.*(?:Open|Opened|Shown|Expanded|Visible|Menu|Confirming|Prompting)|Full)$/

function containsDisclosure({ node }) {
  if (!node || typeof node !== 'object') {
    return false
  }

  if (node.type === 'CallExpression' && [
    'disclosureValue',
    'activateDisclosure',
  ].includes(node.callee.name)) {
    return true
  }

  return Object.entries(node).some(([
    key,
    value,
  ]) => key !== 'parent' && key !== 'loc' && key !== 'range'
    && (Array.isArray(value)
      ? value.some(node => containsDisclosure({ node }))
      : containsDisclosure({ node: value })))
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { shared: 'Use useDisclosure or disclosureValue (activateDisclosure for callbacks) from #web-shared/ui/disclosure.ts for opening triggers, including keyboard handlers.' },
  },
  create(context) {
    const setters = new Set()
    const activationNames = new Set()
    const calls = []
    const branches = []

    const insideActivation = ({ node }) => {
      let parent = node.parent

      while (parent) {
        if (parent.type === 'JSXAttribute' && /^on(?:Click|ContextMenu|KeyDown|KeyUp|PointerDown)$/.test(parent.name.name)) {
          return true
        }

        if (parent.type === 'VariableDeclarator' && activationNames.has(parent.id.name)) {
          return true
        }

        parent = parent.parent
      }

      return false
    }

    return {
      VariableDeclarator({
        id,
        init,
      }) {
        if (id.type === 'ArrayPattern' && init?.type === 'CallExpression' && init.callee.name === 'useState') {
          const setter = id.elements[1]?.name

          if (setter) {
            setters.add(setter)
          }
        }
      },
      JSXAttribute({
        name,
        value,
      }) {
        if (/^on(?:Click|ContextMenu|KeyDown|KeyUp|PointerDown)$/.test(name.name)
          && value?.expression?.type === 'Identifier') {
          activationNames.add(value.expression.name)
        }
      },
      CallExpression({
        callee,
        arguments: args,
        parent,
        loc,
      }) {
        calls.push({
          callee,
          arguments: args,
          parent,
          loc,
        })
      },
      ConditionalExpression({
        parent,
        loc,
        test,
        consequent,
        alternate,
      }) {
        branches.push({
          parent,
          loc,
          test,
          consequent,
          alternate,
        })
      },
      'Program:exit'() {
        for (const node of calls) {
          if (node.callee.type === 'Identifier' && insideActivation({ node })) {
            activationNames.add(node.callee.name)
          }
        }

        for (const node of calls) {
          check({ node })
        }

        for (const node of branches) {
          const action = ({ branch }) => branch.type === 'CallExpression' ? branch.callee.name : undefined
          const first = action({ branch: node.consequent })
          const second = action({ branch: node.alternate })
          const closes = /^(?:hide|close)(?:[A-Z].*)?$/
          const shows = /^(?:show|open|reveal)(?:[A-Z].*)?$/
          const pair = closes.test(first) && shows.test(second)
            || shows.test(first) && closes.test(second)

          if (pair && insideActivation({ node }) && !containsDisclosure({ node: node.test })) {
            context.report({
              loc: node.loc,
              messageId: 'shared',
            })
          }
        }
      },
    }

    function check({ node }) {
      const name = node.callee.name
      const argument = node.arguments[0]

      if (!argument || containsDisclosure({ node: argument })) {
        return
      }

      const inverts = setters.has(name) && PRESENTATION.test(name) && (argument.type === 'UnaryExpression' && argument.operator === '!'
          || argument.type === 'ArrowFunctionExpression' && argument.body.type === 'UnaryExpression' && argument.body.operator === '!')
      const handler = insideActivation({ node })

      const opens = PRESENTATION.test(name ?? '') && handler
          && !(argument.type === 'Literal' && (argument.value === false || argument.value === null))
          && !(argument.type === 'Identifier' && argument.name === 'undefined')

      if (inverts || opens) {
        context.report({
          loc: node.loc,
          messageId: 'shared',
        })
      }
    }
  },
}
