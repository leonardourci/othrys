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

// The folders under the typed path, or under the home folder; the last answer stays while the next one is read.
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
  const listed = useRef<FolderListing>(undefined)
  listed.current = result?.listing ?? listed.current

  return {
    listing: listed.current,
    loading: !result,
    empty: result?.error ?? (result ? 'No folder has this name.' : 'Reading the folders…'),
    short: ({ path }: { path: string }) => home && isInside({
      folder: path,
      root: home,
    }) ? `${HOME}${path.slice(home.length)}` : path,
  }
}
