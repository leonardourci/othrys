import { disclosureValue, sameDisclosureValue } from '#web-shared/ui/disclosure.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import type { MemoryFile } from '#memory/files.ts'
import { ARCHIVE_FILE, OWNER_FILE, WORKERS_FILE } from '#memory/names.ts'
import type { PageSettings } from '#settings/model.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import type { Command } from '#web-connection/connection.ts'
import { titanTitle } from '#web-app/view.ts'
import { useDeslopOverview } from '#web-deslop/deslop-overview.ts'
import { DeslopStatus } from '#web-deslop/project-deslop.tsx'
import { MemoryDialog, type OpenMemory } from '#web-memory/memory-dialog.tsx'
import { RepositoryOwnership } from '#web-projects/ownership.tsx'
import { ProjectDialog } from '#web-projects/project-dialog.tsx'
import { RemoveTitanDialog } from '#web-settings/remove-titan-dialog.tsx'
import { usePageProjects } from '#web-settings/shared-settings.ts'
import type { Save } from '#web-settings/titan-settings.tsx'
import { useCachedList } from '#web-shared/cached-list.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { AddMenu } from '#web-shared/ui/add-menu.tsx'
import { NameChips } from '#web-shared/ui/name-chips.tsx'
import { Place } from '#web-shared/ui/suggestion-picker.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { openDrawing } from '#web-drawings/open-drawing.ts'
import { AddFolder } from './add-folder.tsx'
import { DocumentsDialog } from './documents-dialog.tsx'
import { MemoryTiles } from '#web-memory/memory-tiles.tsx'
import { TitanRow, TitanSection } from './titan-section.tsx'
import { TitanDialog, type TitanWorkspace } from './titan-dialog.tsx'

const SHARED: OpenMemory[] = [
  {
    file: OWNER_FILE,
    name: 'Your preferences',
    icon: 'you',
  },
  {
    file: WORKERS_FILE,
    name: 'Rules for every worker',
    icon: 'workers',
  },
  {
    file: ARCHIVE_FILE,
    name: 'Archive',
    icon: 'archive',
  },
]

type Opened = {
  kind: 'titan' | 'removing'
  id: string
} | {
  kind: 'project'
  name: string
} | {
  kind: 'memory'
  memory: OpenMemory
  list?: string
} | {
  kind: 'documents'
  list: string
}

function titanMemories({
  titan,
  files,
}: {
  titan: TitanSummary
  files: MemoryFile[]
}): OpenMemory[] {
  const archive = `archive/titans/${titan.id}.md`

  return [
    {
      file: `titans/${titan.id}.md`,
      name: titanTitle(titan),
      icon: titan.icon ?? TITAN_MARK,
    },
    ...titan.projects.map(({ name }) => ({
      file: `projects/${projectFolderName({ name })}.md`,
      name,
      icon: 'project',
    })),
    ...files.some(({ file }) => file === archive) ? [
      {
        file: archive,
        name: 'Archive',
        icon: 'archive',
      },
    ] : [],
  ]
}

interface PageContent {
  titans: TitanSummary[]
  projects: ReturnType<typeof usePageProjects>
  files: MemoryFile[]
}

function contentOf({
  titans,
  files,
}: Omit<PageContent, 'projects'>) {
  const own = titans.map(titan => ({
    titan,
    memories: titanMemories({
      titan,
      files,
    }),
  }))
  const known = new Set([
    ...SHARED,
    ...own.flatMap(({ memories }) => memories),
  ].map(({ file }) => file))
  const unclaimed = files.filter(({ file }) => !known.has(file)).map(({ file }) => ({
    file,
    name: file,
    icon: 'file',
  }))

  return {
    own,
    sharedMemories: [
      ...SHARED,
      ...unclaimed,
    ],
  }
}

const hasName = ({
  name,
  query,
}: {
  name: string
  query: string
}) => filterRows({
  rows: [prepareRow({ item: { title: name } })],
  query,
}).length > 0

export function titansHaveName({
  query,
  ...content
}: PageContent & { query: string }): boolean {
  const {
    own,
    sharedMemories,
  } = contentOf(content)

  return [
    ...[
      ...sharedMemories,
      ...own.flatMap(({ memories }) => memories),
    ].map(({ name }) => name),
    ...Object.keys(content.projects),
  ].some(name => hasName({
    name,
    query,
  }))
}

function AddAccount({
  accounts,
  labelOf,
  connected,
  add,
}: {
  accounts: string[]
  labelOf({ name }: { name: string }): string
  connected: boolean
  add({ account }: { account: string }): void
}) {
  const [
    query,
    setQuery,
  ] = useState('')

  return (
    <AddMenu
      label="Add account"
      field="Search accounts"
      items={accounts.map(name => ({
        key: name,
        title: labelOf({ name }),
        detail: '',
        icons: ['you'],
      }))}
      query={query}
      filter={query}
      empty="No account matches."
      disabled={!connected}
      change={({ query }) => setQuery(query)}
      add={({ key }) => add({ account: key })}
    />
  )
}

export function TitansSettings({
  query,
  titans,
  limits,
  workspaces,
  hidden,
  memory: files,
  accountLabels,
  command,
  commandFor,
  leaveTitan,
  openCard,
  save,
  notify,
  connected,
}: {
  query: string
  titans: TitanSummary[]
  limits: PageSettings['titans']
  workspaces: TitanWorkspace[]
  hidden: string[]
  memory: MemoryFile[]
  accountLabels: Record<string, string>
  command: Command
  commandFor({ id }: { id: string }): Command
  leaveTitan({
    id,
    next,
  }: {
    id: string
    next: string
  }): void
  openCard({
    titanId,
    id,
  }: {
    titanId: string
    id: string
  }): void
  save: Save
  notify({ text }: { text: string }): void
  connected: boolean
}) {
  const [
    opened,
    setOpened,
  ] = useState<Opened>()
  const section = useRef<HTMLDivElement>(null)
  const { effective } = useTitanDispatch({ command })
  const registered = Object.keys(effective?.accounts ?? {})
  const accountLabel = ({ name }: { name: string }) => accountLabels[name] ?? name
  const close = () => setOpened(undefined)
  const {
    overview: deslop,
    change: changeDeslop,
  } = useDeslopOverview({
    command,
    notify,
    connected,
  })
  const deslopIn = ({ name }: { name: string }) =>
    deslop?.projects.find(project => project.name === name)

  const changeLimits = async ({
    id,
    args,
  }: {
    id: string
    args: string[]
  }) => {
    try {
      await commandFor({ id })({
        name: 'titan',
        args: [
          'set',
          ...args,
          '--event-id',
          crypto.randomUUID(),
        ],
      })
    } catch (error) {
      notify({ text: (error as Error).message })
    }
  }

  const openMemory = ({ memory }: { memory: OpenMemory }) => setOpened(disclosureValue({
    current: opened,
    opened: {
      kind: 'memory',
      memory,
    },
    closed: undefined,
    same: sameDisclosureValue,
  }))
  const counts = useCachedList<Record<string, number>>({
    key: 'document-counts',
    connected,
    open: true,
    fetch: async () => (await command({
      name: 'documents',
      args: ['count'],
    })).counts as Record<string, number>,
  })
  useEffect(
    () => {
      if (counts.error) {
        notify({ text: counts.error })
      }
    },
    [counts.error],
  )

  const documentsOf = ({ titan }: { titan: string }) => {
    const count = counts.value?.[titan]

    return count ? {
      count,
      open: () => setOpened(disclosureValue({
        current: opened,
        opened: {
          kind: 'documents',
          list: titan,
        },
        closed: undefined,
        same: sameDisclosureValue,
      })),
    } : undefined
  }

  const list = opened && 'list' in opened ? opened.list : undefined
  const openDocument = ({
    file,
    title,
  }: {
    file: string
    title?: string
  }) => setOpened(disclosureValue({
    current: opened,
    opened: {
      kind: 'memory',
      memory: {
        file,
        name: title ?? file.slice(file.lastIndexOf('/') + 1),
        icon: 'file',
      },
      list,
    },
    closed: undefined,
    same: sameDisclosureValue,
  }))
  const allProjects = usePageProjects()
  const projectRows = Object.entries(allProjects)
  const {
    own,
    sharedMemories: allSharedMemories,
  } = contentOf({
    titans,
    files,
  })

  const isShown = ({ name }: { name: string }) => hasName({
    name,
    query,
  })
  const sharedMemories = allSharedMemories.filter(isShown)
  const shownProjects = projectRows.filter(([name]) => isShown({ name }))
  const shownTitans = own.map(({
    titan,
    memories,
  }) => {
    const whole = isShown({ name: titanTitle(titan) })
    const {
      folders,
      accounts = registered,
    } = limits[titan.id] ?? { folders: [] }
    const projects = titan.projects.map(({ name }) => name)

    return {
      titan,
      whole,
      folders,
      accounts,
      addable: registered.filter(name => !accounts.includes(name)),
      projects: whole ? projects : projects.filter(name => isShown({ name })),
      memories: whole ? memories : memories.filter(isShown),
    }
  }).filter(({
    whole,
    memories,
  }) => whole || memories.length > 0)

  const windowFor = (): ReactNode => {
    if (opened?.kind === 'documents') {
      return null
    }

    if (opened?.kind === 'memory') {
      return (
        <MemoryDialog
          key={opened.memory.file}
          memory={opened.memory}
          entry={files.find(({ file }) => file === opened.memory.file)}
          command={command}
          connected={connected}
          notify={notify}
          openDocument={openDocument}
          close={list === undefined ? close : () => setOpened(disclosureValue<Opened | undefined>({
            current: opened,
            opened: {
              kind: 'documents',
              list,
            },
            closed: undefined,
            same: sameDisclosureValue,
          }))}
        />
      )
    }

    if (opened?.kind === 'project') {
      const project = deslopIn(opened)

      return project ? (
        <ProjectDialog
          project={project}
          command={command}
          commandFor={commandFor}
          changeDeslop={changeDeslop}
          openCard={openCard}
          notify={notify}
          connected={connected}
          close={close}
        />
      ) : null
    }

    const titan = titans.find(({ id }) => id === opened?.id)

    if (!opened || !titan) {
      return null
    }

    const workspace = workspaces.find(({ navigation }) => navigation.titanId === titan.id)

    if (opened.kind === 'titan') {
      return (
        <TitanDialog
          titan={titan}
          workspace={workspace}
          hidden={hidden.includes(titan.id)}
          toggleHidden={() => save({
            patch: {
              hiddenTitans: hidden.includes(titan.id)
                ? hidden.filter(id => id !== titan.id)
                : [
                  ...hidden,
                  titan.id,
                ],
            },
          })}
          remove={() => setOpened(disclosureValue({
            current: opened,
            opened: {
              kind: 'removing',
              id: titan.id,
            },
            closed: undefined,
            same: sameDisclosureValue,
          }))}
          command={commandFor({ id: titan.id })}
          notify={notify}
          connected={connected}
          close={close}
        />
      )
    }

    const survivor = titans.find(({ id }) => id !== titan.id)

    return (
      <RemoveTitanDialog
        titan={titan}
        last={!survivor}
        unreadable={Boolean(workspace?.recovery)}
        cards={Object.values(workspace?.state.cards ?? {})}
        command={commandFor({ id: survivor?.id ?? titan.id })}
        starts={() => {
          if (survivor) {
            leaveTitan({
              id: titan.id,
              next: survivor.id,
            })
          }
        }}
        openCard={({ id }) => openCard({
          titanId: titan.id,
          id,
        })}
        close={() => setOpened(disclosureValue({
          current: opened,
          opened: {
            kind: 'titan',
            id: titan.id,
          },
          closed: undefined,
          same: sameDisclosureValue,
        }))}
        removed={() => {
          close()
          section.current?.focus()
        }}
      />
    )
  }

  return (
    <div ref={section} tabIndex={-1} className="outline-none">
      {sharedMemories.length > 0 && (
        <TitanSection name="Shared by all" icon={<Icon name="file" size={ICON_SIZE.heading} />}>
          <TitanRow label="Memories and documents">
            <MemoryTiles
              memories={sharedMemories}
              files={files}
              documents={query ? undefined : documentsOf({ titan: '' })}
              open={openMemory}
            />
          </TitanRow>
        </TitanSection>
      )}
      {shownProjects.length > 0 && (
        <TitanSection name="Projects" icon={<Icon name="project" size={ICON_SIZE.heading} />}>
          {shownProjects.map(([
            name,
            { folder },
          ]) => {
            const project = deslopIn({ name })

            return (
              <TitanRow key={name} label={<b className="min-w-0 wrap-anywhere text-ink">{name}</b>}>
                {folder && <Place path={folder} />}
                {project && (
                  <Button
                    className="ml-auto shrink-0"
                    aria-label={`Open ${name}`}
                    onClick={() => setOpened(disclosureValue({
                      current: opened,
                      opened: {
                        kind: 'project',
                        name,
                      },
                      closed: undefined,
                      same: sameDisclosureValue,
                    }))}
                  >
                    <DeslopStatus project={project} />
                    <span className="text-muted"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>
                  </Button>
                )}
              </TitanRow>
            )
          })}
        </TitanSection>
      )}
      {shownTitans.map(({
        titan,
        whole,
        folders,
        accounts,
        addable,
        projects,
        memories,
      }) => (
        <TitanSection
          key={titan.id}
          name={titanTitle(titan)}
          title={(
            <Button
              className="-ml-1.5 h-7.5 min-w-0 px-1.5 py-0 font-brand text-pane font-bold"
              onClick={() => setOpened(disclosureValue({
                current: opened,
                opened: {
                  kind: 'titan',
                  id: titan.id,
                },
                closed: undefined,
                same: sameDisclosureValue,
              }))}
            >
              <span className="truncate">{titanTitle(titan)}</span>
              {hidden.includes(titan.id) && <span className="text-ui font-normal text-muted">hidden</span>}
              <span className="text-muted"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>
            </Button>
          )}
          icon={<Icon name={titan.icon ?? TITAN_MARK} size={ICON_SIZE.heading} />}
        >
          {(whole || projects.length > 0) && (
            <TitanRow label="Projects">
              <NameChips label="Projects" names={projects} icon="project" />
            </TitanRow>
          )}
          {whole && (
            <TitanRow label="Folders">
              <NameChips
                label="Folders"
                names={folders}
                icon="project"
                remove={({ name }) => void changeLimits({
                  id: titan.id,
                  args: [
                    '--drop',
                    name,
                  ],
                })}
              >
                <AddFolder
                  folders={folders}
                  connected={connected}
                  add={({ folder }) => void changeLimits({
                    id: titan.id,
                    args: [
                      '--add',
                      folder,
                    ],
                  })}
                />
              </NameChips>
            </TitanRow>
          )}
          {whole && (
            <TitanRow label="Accounts">
              <NameChips
                label="Accounts"
                names={accounts}
                labelOf={accountLabel}
                remove={accounts.length > 1 ? ({ name }) => void changeLimits({
                  id: titan.id,
                  args: [
                    '--drop',
                    name,
                  ],
                }) : undefined}
              >
                {addable.length > 0 && (
                  <AddAccount
                    accounts={addable}
                    labelOf={accountLabel}
                    connected={connected}
                    add={({ account }) => void changeLimits({
                      id: titan.id,
                      args: [
                        '--add',
                        account,
                      ],
                    })}
                  />
                )}
              </NameChips>
            </TitanRow>
          )}
          <TitanRow label="Memories and documents">
            <MemoryTiles
              memories={memories}
              files={files}
              documents={whole ? documentsOf({ titan: titan.id }) : undefined}
              open={openMemory}
            />
          </TitanRow>
        </TitanSection>
      ))}
      <RepositoryOwnership
        titans={shownTitans.filter(({ whole }) => whole).map(({ titan }) => titan)}
        commandFor={commandFor}
        connected={connected}
      />
      {list !== undefined && (
        <DocumentsDialog
          key={list}
          titan={list}
          titanName={({ id }) => titans.find(titan => titan.id === id)?.name ?? id}
          command={command}
          open={({ document }) => {
            if (!document.drawing) {
              openDocument(document)

              return
            }

            const {
              titan,
              task,
              name,
            } = document.drawing
            openDrawing({
              titanId: titan,
              task,
              name,
            })
            openCard({
              titanId: titan,
              id: task,
            })
          }}
          close={close}
        />
      )}
      {windowFor()}
    </div>
  )
}
