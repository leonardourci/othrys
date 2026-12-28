import { useState } from 'react'
import { isInside, useFolderList } from '#web-projects/folder-list.ts'
import { splitPath } from '#web-chat/path-completion.ts'
import { AddMenu } from '#web-shared/ui/add-menu.tsx'

export function AddFolder({
  folders,
  connected,
  add,
}: {
  folders: string[]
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

  const roots = folders.map(path => short({ path }))
  const typed = query.trim()
  const { selected } = listing ?? {}
  const isWhole = typed !== '' && !typed.endsWith('/') && selected !== undefined
  const items = [
    ...isWhole ? [selected] : [],
    ...listing?.folders ?? [],
  ].map(({ path }) => {
    const folder = short({ path })
    const taken = roots.some(root => isInside({
      folder,
      root,
    }))

    const {
      directory,
      name,
    } = splitPath({ path: folder })

    return {
      key: folder,
      title: name || directory,
      place: name && directory,
      detail: taken ? 'here' : '',
      icons: ['project'],
      disabled: taken,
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
