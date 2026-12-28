import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import valueParser from 'postcss-value-parser'
import { embeddedResource, pageResource } from './resources.ts'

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
  // eslint-disable-next-line othrys/object-params -- PostCSS owns its visitor signature.
  sheet.walkDecls(declaration => {
    const parsed = valueParser(declaration.value)
    // eslint-disable-next-line othrys/object-params -- The CSS value parser owns its visitor signature.
    parsed.walk(node => {
      if (node.type !== 'function' || node.value.toLowerCase() !== 'url') {
        return
      }

      const address = node.nodes[0]?.value

      if (!address) {
        return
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
    })
    declaration.value = parsed.toString()
  })

  const imports: postcss.AtRule[] = []
  sheet.walkAtRules(
    'import',
    // eslint-disable-next-line othrys/object-params -- PostCSS owns its visitor signature.
    rule => {
      imports.push(rule)
    },
  )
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
