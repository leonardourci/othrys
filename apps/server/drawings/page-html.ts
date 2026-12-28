import type { DefaultTreeAdapterTypes } from 'parse5'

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
