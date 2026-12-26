import { useState } from 'react'
import type { FolderEntry } from '#projects/folders.ts'
import { splitPath } from '#web-chat/path-completion.ts'
import type { Command } from '#web-connection/connection.ts'
import { Choices } from '#web-poleis/add-menu.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import type { PickerItem } from '#web-shared/ui/suggestion-picker.tsx'
import { useFolderList } from './folder-list.ts'
import { useProjectsResource } from './project-resource.ts'

export function AddProjectWindow({
  attached,
  command,
  connected,
  notify,
  close,
}: {
  attached: (string | undefined)[]
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
  close(): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')
  const { mutate } = useProjectsResource({
    command,
    connected,
  })
  const {
    listing,
    loading,
    empty,
    short,
  } = useFolderList({
    query,
    connected,
  })

  const row = ({ path }: FolderEntry): PickerItem => {
    const {
      directory,
      name,
    } = splitPath({ path: short({ path }) })
    const isAttached = attached.includes(path)

    return {
      key: path,
      title: name || directory,
      place: name && directory,
      detail: isAttached ? 'Added' : '',
      icons: ['project'],
      disabled: isAttached,
    }
  }

  const typed = query.trim()
  const recent = typed ? [] : listing?.recent ?? []
  const others = (listing?.folders ?? [])
    .filter(({ path }) => !recent.some(folder => folder.path === path))
  const folders = [
    ...recent.map(folder => ({
      ...row(folder),
      group: 'Folders your agents worked in',
    })),
    ...others.map(folder => ({
      ...row(folder),
      icons: [folder.repository ? 'git' : 'project'],
      opens: !folder.repository,
      group: recent.length ? 'Home folder' : undefined,
    })),
  ]
  const here = typed && listing?.selected ? [
    {
      ...row(listing.selected),
      icons: ['project_add'],
    },
  ] : []
  // Last while browsing, so that a second Enter never adds a folder just opened.
  const items = typed.endsWith('/') ? [
    ...folders,
    ...here,
  ] : [
    ...here,
    ...folders,
  ]

  return (
    <Dialog title="Add project" close={close}>
      <div className="p-4">
        <Choices
          field="Folder"
          icon="project"
          placeholder="~/projects"
          items={items}
          query={query}
          loading={loading}
          empty={empty}
          change={({ query }) => setQuery(query)}
          add={({ key }) => void mutate({
            args: [
              'add',
              key,
            ],
          }).catch((error: Error) => notify({ text: error.message }))}
          into={({ key }) => `${short({ path: key })}/`}
          close={close}
        />
      </div>
    </Dialog>
  )
}
