import { useEffect, useRef, useState, type ReactNode } from 'react'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import type { TitanSummary } from '#connection/server-titans.ts'
import type { MemoryFile } from '#memory/files.ts'
import { ARCHIVE_FILE, OWNER_FILE, WORKERS_FILE } from '#memory/names.ts'
import { DEFAULT_POLIS } from '#memory/owner-polis.ts'
import type { Polis } from '#poleis/poleis.service.ts'
import { projectFolderName } from '#projects/folder-name.ts'
import { TITAN_MARK } from '#titan/titan-names.ts'
import type { Command } from '#web-connection/connection.ts'
import { NewMenu, type CreateTitan } from '#web-app/new-menu.tsx'
import { polisGroups } from './polis-bar.tsx'
import { lookCommand, polisTone } from './polis-looks.tsx'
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
import { ChipButton, ChipList } from '#web-shared/ui/chip.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { polisIconId } from '#web-shared/ui/icons/identity.ts'
import { Place } from '#web-shared/ui/suggestion-picker.tsx'
import { useTitanDispatch } from '#web-accounts/heads-dispatch.ts'
import { openDrawing } from '#web-drawings/open-drawing.ts'
import { AddFolder } from './add-folder.tsx'
import { DocumentsDialog } from './documents-dialog.tsx'
import { LooksDialog } from './looks-dialog.tsx'
import { MemoryTiles } from './memory-tiles.tsx'
import { AddAccount, AlsoIn, AttachProject, NameChips } from './polis-chips.tsx'
import { PolisName } from './polis-name.tsx'
import { PolisRow, PolisSection, polisAnchor } from './polis-section.tsx'
import { TitanDialog, type TitanWorkspace } from './titan-dialog.tsx'

const NO_POLIS: Pick<Polis, 'folders' | 'accounts'> = {
  folders: [],
  accounts: [],
}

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
  kind: 'looks'
  polis: string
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

function polisMemories({
  polis,
  icon,
  titans,
  projects,
  files,
}: {
  polis: string
  icon: string
  titans: TitanSummary[]
  projects: string[]
  files: MemoryFile[]
}): OpenMemory[] {
  const archive = `archive/${polis}.md`

  return [
    {
      file: `poleis/${polis}.md`,
      name: 'Everything in this polis',
      icon,
    },
    ...titans.map(titan => ({
      file: `titans/${titan.id}.md`,
      name: titanTitle(titan),
      icon: titan.icon ?? TITAN_MARK,
    })),
    ...projects.map(name => ({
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
  poleis: Record<string, Polis>
  projects: ReturnType<typeof usePageProjects>
  files: MemoryFile[]
}

function contentOf({
  titans,
  poleis,
  projects: allProjects,
  files,
}: PageContent) {
  const groups = polisGroups({
    titans,
    poleis,
  }).map(group => {
    const icon = polisIconId({ icon: group.icon ?? 'temple' })
    const projects = Object.entries(allProjects).flatMap(([
      name,
      { poleis },
    ]) => poleis.includes(group.name) ? [name] : [])

    return {
      ...group,
      iconId: icon,
      projects,
      settings: poleis[group.name] ?? NO_POLIS,
      memories: polisMemories({
        polis: group.name,
        icon,
        titans: group.titans,
        projects,
        files,
      }),
    }
  })
  const known = new Set([
    ...SHARED,
    ...groups.flatMap(({ memories }) => memories),
  ].map(({ file }) => file))
  const unclaimed = files.filter(({ file }) => !known.has(file)).map(({ file }) => ({
    file,
    name: file,
    icon: 'file',
  }))

  return {
    groups,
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

export function poleisHaveName({
  query,
  ...content
}: PageContent & { query: string }): boolean {
  const {
    groups,
    sharedMemories,
  } = contentOf(content)

  return [
    ...sharedMemories.map(({ name }) => name),
    ...Object.keys(content.projects),
    ...groups.flatMap(({
      name,
      titans,
      memories,
    }) => [
      name,
      ...titans.map(titanTitle),
      ...memories.map(memory => memory.name),
    ]),
  ].some(name => hasName({
    name,
    query,
  }))
}

export function PoleisSettings({
  query,
  titans,
  createTitan,
  poleis,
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
  createTitan: CreateTitan
  poleis: Record<string, Polis>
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

  const changePolis = async ({
    name,
    args,
  }: {
    name: string
    args: string[]
  }) => {
    try {
      await command({
        name: 'polis',
        args: [
          '--name',
          name,
          ...args,
          '--event-id',
          crypto.randomUUID(),
        ],
      })

      return true
    } catch (error) {
      notify({ text: (error as Error).message })

      return false
    }
  }

  const openMemory = ({ memory }: { memory: OpenMemory }) => setOpened({
    kind: 'memory',
    memory,
  })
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
  useEffect(
    () => {
      const card = document.getElementById(location.hash.slice(1))
      card?.scrollIntoView()
    },
    [location.hash],
  )

  const documentsOf = ({ polis }: { polis: string }) => {
    const count = counts.value?.[polis]

    return count ? {
      count,
      open: () => setOpened({
        kind: 'documents',
        list: polis,
      }),
    } : undefined
  }

  const list = opened && 'list' in opened ? opened.list : undefined
  const openDocument = ({
    file,
    title,
  }: {
    file: string
    title?: string
  }) => setOpened({
    kind: 'memory',
    memory: {
      file,
      name: title ?? file.slice(file.lastIndexOf('/') + 1),
      icon: 'file',
    },
    list,
  })
  const allProjects = usePageProjects()
  const projectRows = Object.entries(allProjects)
  const {
    groups,
    sharedMemories: allSharedMemories,
  } = contentOf({
    titans,
    poleis,
    projects: allProjects,
    files,
  })

  const isShown = ({ name }: { name: string }) => hasName({
    name,
    query,
  })
  const sharedMemories = allSharedMemories.filter(isShown)
  const shownProjects = projectRows.filter(([name]) => isShown({ name }))
  const shownGroups = groups.map(group => {
    const whole = isShown(group)
    const { accounts } = group.settings
    const addable = registered.filter(name => !accounts.includes(name))

    return {
      ...group,
      whole,
      addable,
      shownTitans: whole ? group.titans : group.titans
        .filter(titan => isShown({ name: titanTitle(titan) })),
      shownProjects: whole ? group.projects : group.projects.filter(name => isShown({ name })),
      shownMemories: whole ? group.memories : group.memories.filter(isShown),
    }
  }).filter(group => group.whole || group.shownTitans.length > 0
    || group.shownProjects.length > 0 || group.shownMemories.length > 0)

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
          close={list === undefined ? close : () => setOpened({
            kind: 'documents',
            list,
          })}
        />
      )
    }

    if (opened?.kind === 'looks') {
      const hasTitans = titans.some(titan => (titan.polis ?? DEFAULT_POLIS) === opened.polis)

      return (
        <LooksDialog
          name={opened.polis}
          polis={poleis[opened.polis] ?? {}}
          change={({ look }) => {
            command(lookCommand({
              polis: opened.polis,
              look,
            })).catch((error: Error) => notify({ text: error.message }))
          }}
          remove={hasTitans ? undefined : () => {
            close()
            void changePolis({
              name: opened.polis,
              args: ['--remove'],
            })
          }}
          close={close}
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
          remove={() => setOpened({
            kind: 'removing',
            id: titan.id,
          })}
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
        close={() => setOpened({
          kind: 'titan',
          id: titan.id,
        })}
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
        <PolisSection name="Shared by all" icon={<Icon name="file" size={ICON_SIZE.heading} />}>
          <PolisRow label="Memories and documents">
            <MemoryTiles
              memories={sharedMemories}
              files={files}
              documents={query ? undefined : documentsOf({ polis: '' })}
              open={openMemory}
            />
          </PolisRow>
        </PolisSection>
      )}
      {shownProjects.length > 0 && (
        <PolisSection name="Projects" icon={<Icon name="project" size={ICON_SIZE.heading} />}>
          {shownProjects.map(([
            name,
            { folder },
          ]) => {
            const project = deslopIn({ name })

            return (
              <PolisRow key={name} label={<b className="min-w-0 wrap-anywhere text-ink">{name}</b>}>
                {folder && <Place path={folder} />}
                {project && (
                  <Button
                    className="ml-auto shrink-0"
                    aria-label={`Open ${name}`}
                    onClick={() => setOpened({
                      kind: 'project',
                      name,
                    })}
                  >
                    <DeslopStatus project={project} />
                    <span className="text-muted"><Icon name="chevron_right" size={ICON_SIZE.inline} /></span>
                  </Button>
                )}
              </PolisRow>
            )
          })}
        </PolisSection>
      )}
      {shownGroups.map(group => (
        <PolisSection
          key={group.name}
          id={polisAnchor({ polis: group.name })}
          name={group.name}
          tone={polisTone(group)}
          title={group.saved ? (
            <PolisName
              name={group.name}
              rename={({ to }) => changePolis({
                name: group.name,
                args: [
                  '--rename',
                  to,
                ],
              })}
            />
          ) : group.name}
          icon={group.saved ? (
            <IconButton
              icon={group.iconId}
              iconSize={ICON_SIZE.heading}
              label={`Icon and color of ${group.name}`}
              title="Icon and color"
              disabled={!connected}
              onClick={() => setOpened({
                kind: 'looks',
                polis: group.name,
              })}
            />
          ) : <Icon name={group.iconId} size={ICON_SIZE.heading} />}
        >
          {(group.whole || group.shownTitans.length > 0) && (
            <PolisRow label="Titans">
              <ChipList role="list" aria-label="Titans">
                {group.shownTitans.map(titan => (
                  <span key={titan.id} role="listitem">
                    <ChipButton
                      icon={titan.icon ?? TITAN_MARK}
                      onClick={() => setOpened({
                        kind: 'titan',
                        id: titan.id,
                      })}
                    >
                      <b className="truncate">{titanTitle(titan)}</b>
                      {hidden.includes(titan.id) && <span className="text-muted">hidden</span>}
                    </ChipButton>
                  </span>
                ))}
                <NewMenu
                  label={`New Titan in ${group.name}`}
                  titans={titans}
                  poleis={poleis}
                  polis={group.name}
                  connected={connected}
                  command={command}
                  createTitan={createTitan}
                  notify={notify}
                />
              </ChipList>
            </PolisRow>
          )}
          {(group.whole || group.shownProjects.length > 0) && (
            <PolisRow label="Attached projects">
              <NameChips
                label="Attached projects"
                names={group.shownProjects}
                icon="project"
                removeLabel="Take off"
                stays={({ name }) => Boolean(allProjects[name]?.byItself)}
                mark={({ name }) => (
                  <AlsoIn
                    poleis={groups.filter(other => other.name !== group.name
                      && other.projects.includes(name))}
                  />
                )}
                remove={({ name }) => void changePolis({
                  name: group.name,
                  args: [
                    '--detach',
                    name,
                  ],
                })}
              >
                {group.saved && (
                  <AttachProject
                    projects={allProjects}
                    polis={group.name}
                    connected={connected}
                    attach={({ project }) => void changePolis({
                      name: group.name,
                      args: [
                        '--attach',
                        project,
                      ],
                    })}
                  />
                )}
              </NameChips>
            </PolisRow>
          )}
          {group.whole && (
            <PolisRow label="Folders">
              <NameChips
                label="Folders"
                names={group.settings.folders}
                icon="project"
                remove={({ name }) => void changePolis({
                  name: group.name,
                  args: [
                    '--drop',
                    name,
                  ],
                })}
              >
                {group.saved && (
                  <AddFolder
                    folders={group.settings.folders}
                    poleis={poleis}
                    polis={group.name}
                    connected={connected}
                    add={({ folder }) => void changePolis({
                      name: group.name,
                      args: [
                        '--add',
                        folder,
                      ],
                    })}
                  />
                )}
              </NameChips>
            </PolisRow>
          )}
          {group.whole && (
            <PolisRow label="Accounts">
              <NameChips
                label="Accounts"
                names={group.settings.accounts}
                labelOf={accountLabel}
                remove={group.settings.accounts.length > 1 ? ({ name }) => void changePolis({
                  name: group.name,
                  args: [
                    '--drop',
                    name,
                  ],
                }) : undefined}
              >
                {group.saved && group.addable.length > 0 && (
                  <AddAccount
                    accounts={group.addable}
                    labelOf={accountLabel}
                    connected={connected}
                    add={({ account }) => void changePolis({
                      name: group.name,
                      args: [
                        '--add',
                        account,
                      ],
                    })}
                  />
                )}
              </NameChips>
            </PolisRow>
          )}
          {(group.whole || group.shownMemories.length > 0) && (
            <PolisRow label="Memories and documents">
              <MemoryTiles
                memories={group.shownMemories}
                files={files}
                documents={group.whole ? documentsOf({ polis: group.name }) : undefined}
                open={openMemory}
              />
            </PolisRow>
          )}
        </PolisSection>
      ))}
      {shownGroups.filter(({ whole }) => whole).map(group => (
        <RepositoryOwnership
          key={group.name}
          titans={group.titans}
          commandFor={commandFor}
          connected={connected}
        />
      ))}
      {list !== undefined && (
        <DocumentsDialog
          key={list}
          polis={list}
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
