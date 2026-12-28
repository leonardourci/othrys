import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'
import { embeddedResource, pageResource } from './resources.ts'

function nodesIn({ container }: { container: postcss.Container }): postcss.ChildNode[] {
  return (container.nodes ?? []).flatMap(node => node.type === 'decl' || node.type === 'comment' ? [node] : [
    node,
    ...nodesIn({ container: node }),
  ])
}

function valueNodes({ nodes }: { nodes: valueParser.Node[] }): valueParser.Node[] {
  return nodes.flatMap(node => node.type === 'function' ? [
    node,
    ...valueNodes({ nodes: node.nodes }),
  ] : [node])
}

export function packCss({
  css,
  from,
  root,
  visited = new Set<string>(),
}: {
  css: string
  from: string
  root: string
  visited?: Set<string>
}): string {
  const sheet = postcss.parse(
    css,
    { from },
  )
  const rules = nodesIn({ container: sheet })

  for (const declaration of rules) {
    if (declaration.type !== 'decl') {
      continue
    }

    const parsed = valueParser(declaration.value)

    for (const node of valueNodes({ nodes: parsed.nodes })) {
      if (node.type !== 'function' || node.value.toLowerCase() !== 'url') {
        continue
      }

      const address = node.nodes[0]?.value

      if (!address) {
        continue
      }

      const packed = embeddedResource({
        root,
        from,
        address,
      })

      if (packed !== address) {
        node.nodes = [
          {
            type: 'string',
            quote: '"',
            value: packed,
            sourceIndex: 0,
            sourceEndIndex: 0,
          },
        ]
      }
    }

    declaration.value = parsed.toString()
  }

  const imports = rules.filter((rule): rule is postcss.AtRule => rule.type === 'atrule' && rule.name.toLowerCase() === 'import')
  imports.forEach(
    rule => {
      const parsed = valueParser(rule.params)
      const first = parsed.nodes.find(node => node.type !== 'space' && node.type !== 'comment')
      const address = first?.type === 'function' && first.value.toLowerCase() === 'url'
        ? first.nodes[0]?.value : first?.value

      if (!first || !address) {
        return
      }

      const path = pageResource({
        root,
        from,
        address,
      })

      if (!path) {
        return
      }

      if (visited.has(path)) {
        rule.remove()

        return
      }

      const next = new Set(visited).add(path)
      const imported = packCss({
        css: readFileSync(
          path,
          'utf8',
        ),
        from: path,
        root,
        visited: next,
      })
      let nodes = postcss.parse(imported).nodes
      const rest = valueParser(rule.params.slice(first.sourceEndIndex))
      const conditions = rest.nodes.filter(node => node.type !== 'space' && node.type !== 'comment')
      const layer = conditions[0]

      if (layer?.value === 'layer') {
        const params = layer.type === 'function' ? valueParser.stringify(layer.nodes) : ''
        nodes = [
          postcss.atRule({
            name: 'layer',
            params,
          }).append(nodes),
        ]
        conditions.shift()
      }

      const supports = conditions[0]

      if (supports?.type === 'function' && supports.value === 'supports') {
        nodes = [
          postcss.atRule({
            name: 'supports',
            params: `(${valueParser.stringify(supports.nodes)})`,
          }).append(nodes),
        ]
        conditions.shift()
      }

      const media = conditions.map(node => valueParser.stringify(node)).join(' ')

      if (media) {
        nodes = [
          postcss.atRule({
            name: 'media',
            params: media,
          }).append(nodes),
        ]
      }

      rule.replaceWith(...nodes)
    },
  )

  return sheet.toString()
}
