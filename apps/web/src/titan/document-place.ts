import { createContext } from 'react'

interface DocumentPlace {
  // The shown document's folder under the home, such as documents/daemons.
  folder: string
  open({ file }: { file: string }): void
}

// Set around a shown document, so its images and links to other documents are found from its own folder.
export const DocumentPlaceContext = createContext<DocumentPlace | undefined>(undefined)

const DOCUMENT = /^documents\/.+\.(?:md|html)$/

// The file a document's own relative address names, or nothing for an address that leads elsewhere.
export function documentFile({
  place,
  href,
}: {
  place?: DocumentPlace
  href: string
}): string | undefined {
  if (!place || /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(href)) {
    return undefined
  }

  const { pathname } = new URL(
    href,
    `http://home/${place.folder}/`,
  )
  const file = decodeURIComponent(pathname.slice(1))

  return file.startsWith('documents/') ? file : undefined
}

export const isDocument = ({ file }: { file: string }) => DOCUMENT.test(file)
