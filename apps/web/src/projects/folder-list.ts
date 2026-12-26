import { useRef } from 'react'
import type { FolderListing } from '#projects/folders.ts'
import { useFolders } from './folders.ts'

const HOME = '~'

export const isInside = ({
  folder,
  root,
}: {
  folder: string
  root: string
}) => folder === root || folder.startsWith(`${root}/`)

export function useFolderList({
  query,
  connected,
}: {
  query: string
  connected: boolean
}) {
  const home = useFolders({
    path: HOME,
    repository: '',
    connected,
  })?.listing?.selected?.path
  const result = useFolders({
    path: query.trim() || HOME,
    repository: '',
    connected,
  })
  const lastListing = useRef<FolderListing>(undefined)
  lastListing.current = result?.listing ?? lastListing.current

  return {
    listing: lastListing.current,
    loading: !result,
    empty: result?.error ?? (result ? 'No folder has this name.' : 'Reading the folders…'),
    short: ({ path }: { path: string }) => home && isInside({
      folder: path,
      root: home,
    }) ? `${HOME}${path.slice(home.length)}` : path,
  }
}
