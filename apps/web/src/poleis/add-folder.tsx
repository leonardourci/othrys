import { useRef, useState } from 'react'
import type { FolderListing } from '#projects/folders.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { useFolders } from '#web-projects/folders.ts'
import { splitPath } from '#web-titan/path-completion.ts'
import { AddMenu } from './add-menu.tsx'

const HOME = '~'

const isInside = ({
  folder,
  root,
}: {
  folder: string
  root: string
}) => folder === root || folder.startsWith(`${root}/`)

export function AddFolder({
  folders,
  poleis,
  polis,
  connected,
  add,
}: {
  folders: string[]
  poleis: Record<string, Pick<Polis, 'folders'>>
  // The polis that gets the folder; a new one has no name yet.
  polis?: string
  connected: boolean
  add({ folder }: { folder: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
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
  // The last list stays while the next one loads, so the menu does not blink at every letter.
  const listed = useRef<FolderListing>(undefined)
  listed.current = result?.listing ?? listed.current

  const short = ({ path }: { path: string }) => home && isInside({
    folder: path,
    root: home,
  }) ? `${HOME}${path.slice(home.length)}` : path

  const taken = [
    ...folders.map(folder => ({
      folder,
      by: 'here',
    })),
    ...Object.entries(poleis).filter(([name]) => name !== polis)
      .flatMap(([
        name,
        other,
      ]) => other.folders.map(folder => ({
        folder,
        by: name,
      }))),
  ].map(entry => ({
    ...entry,
    folder: short({ path: entry.folder }),
  }))
  const typed = query.trim()
  const { selected } = listed.current ?? {}
  // A whole path names its folder; one that ends in a slash asks for what is in it.
  const isWhole = typed !== '' && !typed.endsWith('/') && selected !== undefined
  const items = [
    ...isWhole ? [selected] : [],
    ...listed.current?.folders ?? [],
  ].map(({ path }) => {
    const folder = short({ path })
    const owner = taken.find(entry => isInside({
      folder,
      root: entry.folder,
    }) || (entry.by !== 'here' && isInside({
      folder: entry.folder,
      root: folder,
    })))

    const {
      directory,
      name,
    } = splitPath({ path: folder })

    return {
      key: folder,
      title: name || directory,
      place: name && directory,
      detail: owner?.by ?? '',
      icons: ['project'],
      disabled: owner !== undefined,
    }
  })

  return (
    <AddMenu
      label="Add folder"
      field="Folder"
      placeholder="~/projects"
      items={items}
      query={query}
      loading={!result}
      empty={result?.error ?? (result ? 'No folder has this name.' : 'Reading the folders…')}
      disabled={!connected}
      change={({ query }) => setQuery(query)}
      add={({ key }) => add({ folder: key })}
      into={({ key }) => `${key}/`}
    />
  )
}
