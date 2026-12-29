import type { DefaultTreeAdapterTypes } from 'parse5'

const DOCTYPE = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i

// What Othrys adds goes after the doctype: anything before it switches a page to the browser's old layout rules.
export const doctypeOf = ({ html }: { html: string }): string => DOCTYPE.exec(html)?.[0] ?? ''

type PageElement = DefaultTreeAdapterTypes.Element
type PageNode = DefaultTreeAdapterTypes.Node

export function pageElements({ node }: { node: PageNode }): PageElement[] {
  const elements: PageElement[] = []

  const collect = ({ node }: { node: PageNode }) => {
    if ('tagName' in node) {
      elements.push(node)
    }

    if ('childNodes' in node) {
      for (const child of node.childNodes) {
        collect({ node: child })
      }
    }

    if ('content' in node) {
      collect({ node: node.content })
    }
  }

  collect({ node })

  return elements
}

export const attribute = ({
  element,
  name,
}: {
  element: PageElement
  name: string
}) => element.attrs.find(item => item.name === name)

type ImportMap = { imports?: Record<string, unknown> } & Record<string, unknown>

export function importMapOf({ text }: { text: string }): ImportMap {
  try {
    const map = JSON.parse(text)

    return typeof map === 'object' && map !== null && !Array.isArray(map) ? map : {}
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {}
    }

    throw error
  }
}

export const pageText = ({ element }: { element: PageElement }) => element.childNodes.flatMap(node => 'value' in node ? [node.value] : []).join('')

export function setPageText({
  element,
  text,
}: {
  element: PageElement
  text: string
}) {
  element.childNodes = [
    {
      nodeName: '#text',
      value: text,
      parentNode: element,
    },
  ]
}
