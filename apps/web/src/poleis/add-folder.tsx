import { useState } from 'react'
import type { Polis } from '#poleis/poleis.service.ts'
import { isInside, useFolderList } from '#web-projects/folder-list.ts'
import { splitPath } from '#web-chat/path-completion.ts'
import { AddMenu } from './add-menu.tsx'

export function AddFolder({
  folders,
  poleis,
  polis,
  connected,
  add,
}: {
  folders: string[]
  poleis: Record<string, Pick<Polis, 'folders'>>
  polis?: string
  connected: boolean
  add({ folder }: { folder: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const {
    listing,
    loading,
    empty,
    short,
  } = useFolderList({
    query,
    connected,
  })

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
  const { selected } = listing ?? {}
  const isWhole = typed !== '' && !typed.endsWith('/') && selected !== undefined
  const items = [
    ...isWhole ? [selected] : [],
    ...listing?.folders ?? [],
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
      icon="project"
      placeholder="~/projects"
      items={items}
      query={query}
      loading={loading}
      empty={empty}
      disabled={!connected}
      change={({ query }) => setQuery(query)}
      add={({ key }) => add({ folder: key })}
      into={({ key }) => `${key}/`}
    />
  )
}
