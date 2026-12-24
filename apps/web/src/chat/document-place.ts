import { createContext } from 'react'

interface DocumentPlace {
  folder: string
  open({ file }: { file: string }): void
}

export const DocumentPlaceContext = createContext<DocumentPlace | undefined>(undefined)

const DOCUMENT = /^documents\/.+\.(?:md|html)$/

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

  try {
    const file = decodeURIComponent(pathname.slice(1))

    return file.startsWith('documents/') ? file : undefined
  } catch (error) {
    if (error instanceof URIError) {
      return undefined
    }

    throw error
  }
}

export const isDocument = ({ file }: { file: string }) => DOCUMENT.test(file)
