import { OTHRYS_ROOT } from '#store/installation.ts'
import { inform } from '#cli/command-notices.ts'
import { log } from '#diagnostics/diagnostics.ts'
import {
  ORCHESTRATE_SKILL,
  REPORT_PROGRESS_SKILL,
  CLI_SKILL,
  SETTINGS_SKILL,
  TITAN_SKILLS,
  GLOBAL_SKILLS,
} from './skill-names.ts'
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const LEGACY_SETTINGS_SKILL = 'othrys-settings'
const LEGACY_CLI_SKILL = 'othrys-cli'

const SOURCE = join(
  OTHRYS_ROOT,
  'skills',
)

export const skillSource = ({ name }: { name: string }) => join(
  SOURCE,
  name,
  'SKILL.md',
)

function syncReferences({
  shippedFolder,
  installedFolder,
}: {
  shippedFolder: string
  installedFolder: string
}) {
  const shipped = existsSync(shippedFolder) ? readdirSync(shippedFolder) : []

  if (!shipped.length) {
    rmSync(
      installedFolder,
      {
        recursive: true,
        force: true,
      },
    )

    return
  }

  cpSync(
    shippedFolder,
    installedFolder,
    { recursive: true },
  )
  const dropped = readdirSync(installedFolder).filter(file => !shipped.includes(file))

  for (const file of dropped) {
    rmSync(
      join(
        installedFolder,
        file,
      ),
      {
        recursive: true,
        force: true,
      },
    )
  }
}

function copySkills({
  folder,
  names,
  missing,
}: {
  folder: string
  names: readonly string[]
  missing?: ({ path }: { path: string }) => void
}): string[] {
  const installed: string[] = []

  for (const name of names) {
    const source = skillSource({ name })
    let content: string

    try {
      content = readFileSync(
        source,
        'utf8',
      )
    } catch (error) {
      if (missing && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        missing({ path: source })

        continue
      }

      throw error
    }

    const dir = join(
      folder,
      '.agents',
      'skills',
      name,
    )
    mkdirSync(
      dir,
      { recursive: true },
    )
    writeFileSync(
      join(
        dir,
        'SKILL.md',
      ),
      content,
    )
    syncReferences({
      shippedFolder: join(
        dirname(source),
        'references',
      ),
      installedFolder: join(
        dir,
        'references',
      ),
    })
    installed.push(dir)
  }

  return installed
}

export function prepareHelperFolder({
  folder,
  instructions,
}: {
  folder: string
  instructions: string
}) {
  mkdirSync(
    folder,
    { recursive: true },
  )

  for (const name of [
    ...TITAN_SKILLS,
    LEGACY_SETTINGS_SKILL,
  ]) {
    rmSync(
      join(
        folder,
        '.agents',
        'skills',
        name,
      ),
      {
        recursive: true,
        force: true,
      },
    )
  }

  writeFileSync(
    join(
      folder,
      'AGENTS.md',
    ),
    instructions + '\n',
  )
  writeFileSync(
    join(
      folder,
      'CLAUDE.md',
    ),
    '@AGENTS.md\n',
  )
}

export function prepareTitanFolder({
  folder,
  instructions,
}: {
  folder: string
  instructions?: string
}) {
  mkdirSync(
    folder,
    { recursive: true },
  )

  const installed = copySkills({
    folder,
    names: TITAN_SKILLS,
    missing: ({ path }) => log({
      level: 'warn',
      operation: 'skills.missing',
      name: basename(dirname(path)),
      error: 'A shipped skill is missing; Titan continues with the others. Run /upgrade to repair the install.',
    }),
  })
  const skillsFolder = join(
    folder,
    '.agents',
    'skills',
  )

  if (installed.includes(join(
    skillsFolder,
    SETTINGS_SKILL,
  ))) {
    rmSync(
      join(
        skillsFolder,
        LEGACY_SETTINGS_SKILL,
      ),
      {
        recursive: true,
        force: true,
      },
    )
  }

  const orchestrate = join(
    skillsFolder,
    ORCHESTRATE_SKILL,
  )
  let contract = 'The shipped Othrys orchestration skill is missing. Tell the owner to run /upgrade to repair the install before taking on work.'

  if (installed.includes(orchestrate)) {
    contract = readFileSync(
      join(
        orchestrate,
        'SKILL.md',
      ),
      'utf8',
    ).replace(
      /^---\n[\s\S]*?\n---\n+/,
      '',
    )
      .replaceAll(
        '(references/',
        `(.agents/skills/${ORCHESTRATE_SKILL}/references/`,
      )
  }

  writeFileSync(
    join(
      folder,
      'AGENTS.md',
    ),
    instructions ? `${instructions}\n\n${contract}` : contract,
  )
  writeFileSync(
    join(
      folder,
      'CLAUDE.md',
    ),
    '@AGENTS.md\n',
  )
  const claude = join(
    folder,
    '.claude',
    'skills',
  )

  if (!lstatSync(
    claude,
    { throwIfNoEntry: false },
  )) {
    mkdirSync(
      dirname(claude),
      { recursive: true },
    )
    symlinkSync(
      join(
        '..',
        '.agents',
        'skills',
      ),
      claude,
      'dir',
    )
  }
}

export interface SkillLocation {
  userHome?: string
  claudeConfigDir?: string
}

interface SetupOptions extends SkillLocation {
  remove?: boolean
  preview?: boolean
}

function canonicalPath({ path }: { path: string }): string {
  if (existsSync(path)) {
    return realpathSync(path)
  }

  return join(
    canonicalPath({ path: dirname(path) }),
    basename(path),
  )
}

function skillLinks(
  {
    userHome = homedir(),
    claudeConfigDir = process.env.CLAUDE_CONFIG_DIR,
    names = GLOBAL_SKILLS,
  }: SkillLocation & { names?: readonly string[] } = {},
) {
  const folders = [
    join(
      claudeConfigDir || join(
        userHome,
        '.claude',
      ),
      'skills',
    ),
    join(
      userHome,
      '.agents',
      'skills',
    ),
  ]
  const paths = new Set<string>()

  return folders.flatMap(folder => names.flatMap(name => {
    const path = join(
      canonicalPath({ path: resolve(folder) }),
      name,
    )

    if (paths.has(path)) {
      return []
    }

    paths.add(path)
    const source = resolve(
      SOURCE,
      name,
    )
    const stat = lstatSync(
      path,
      { throwIfNoEntry: false },
    )
    const owned = !!stat?.isSymbolicLink() && isOwnedSkillLink({
      path,
      source,
    })
    const status = !stat ? 'missing' : owned && existsSync(join(
      source,
      'SKILL.md',
    )) ? 'ready' : 'conflict'

    return [
      {
        name,
        path,
        source,
        status,
        owned,
      },
    ]
  }))
}

function isOwnedSkillLink({
  path,
  source,
}: {
  path: string
  source: string
}): boolean {
  try {
    return resolve(
      dirname(path),
      readlinkSync(path),
    ) === source
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'EINVAL')) {
      return false
    }

    throw error
  }
}

function ownedLegacyCliLinks({
  userHome,
  claudeConfigDir,
}: SkillLocation) {
  return skillLinks({
    userHome,
    claudeConfigDir,
    names: [LEGACY_CLI_SKILL],
  }).filter(link => link.owned)
}

function linkShippedSkillsMissingFromInstalledFolders({
  userHome,
  claudeConfigDir,
}: SkillLocation) {
  const links = skillLinks({
    userHome,
    claudeConfigDir,
  })
  const folders = links.filter(link => link.name === CLI_SKILL && link.status === 'ready')
    .map(link => dirname(link.path))

  for (const link of links) {
    if (link.status === 'missing' && folders.includes(dirname(link.path))) {
      symlinkSync(
        link.source,
        link.path,
        'dir',
      )
    }
  }
}

export function refreshSkillLinks({
  userHome,
  claudeConfigDir,
}: SkillLocation = {}) {
  const replacementSource = skillSource({ name: CLI_SKILL })

  if (!existsSync(replacementSource)) {
    return
  }

  const legacy = ownedLegacyCliLinks({
    userHome,
    claudeConfigDir,
  })

  for (const link of legacy) {
    const replacement = join(
      dirname(link.path),
      CLI_SKILL,
    )

    try {
      symlinkSync(
        dirname(replacementSource),
        replacement,
        'dir',
      )
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    }

    if (isOwnedSkillLink(link)) {
      rmSync(
        link.path,
        { force: true },
      )
    }
  }

  linkShippedSkillsMissingFromInstalledFolders({
    userHome,
    claudeConfigDir,
  })
}

export function skillStatus({
  userHome,
  claudeConfigDir,
}: SkillLocation = {}): string {
  const links = skillLinks({
    userHome,
    claudeConfigDir,
  })
  const pending = links.filter(link => link.status !== 'ready')
  const conflict = pending.find(link => link.status === 'conflict')

  return conflict ? `conflict: ${conflict.path}` : pending.length ? `missing: ${pending.length} global skill links` : 'ready'
}

export function setupSkills(
  {
    remove = false,
    preview = false,
    userHome,
    claudeConfigDir,
  }: SetupOptions = {},
) {
  const currentLinks = skillLinks({
    userHome,
    claudeConfigDir,
  })
  const replacementAvailable = existsSync(skillSource({ name: CLI_SKILL }))
  const legacyLinks = remove || replacementAvailable ? ownedLegacyCliLinks({
    userHome,
    claudeConfigDir,
  }) : []

  if (!remove) {
    if (!replacementAvailable) {
      inform({
        reason: `The shipped ${CLI_SKILL} skill is missing`,
        clear: 'Repair the Othrys installation and rerun othrys setup skills',
      })
    }

    for (const link of currentLinks.filter(link => link.status === 'conflict')) {
      inform({
        reason: `Kept the existing skill at ${link.path}`,
        clear: 'Move that skill aside and run othrys setup skills to install the Othrys link',
      })
    }
  }

  const skills = [
    ...currentLinks,
    ...legacyLinks,
  ].map(link => {
    let change = 'unchanged'

    if (remove || link.name === LEGACY_CLI_SKILL) {
      if (link.owned) {
        change = 'removed'
      }
    } else if (link.status === 'missing' && (link.name !== CLI_SKILL || replacementAvailable)) {
      change = 'installed'
    }

    if (!preview && change === 'installed') {
      mkdirSync(
        dirname(link.path),
        { recursive: true },
      )
      symlinkSync(
        link.source,
        link.path,
        'dir',
      )
    } else if (!preview && change === 'removed') {
      unlinkSync(link.path)
    }

    return {
      name: link.name,
      path: link.path,
      source: link.source,
      change,
    }
  })

  return {
    skills,
    ...(preview ? { preview: 'nothing written; rerun without --preview to apply' } : {}),
    help: [remove ? 'Run `othrys setup skills` to install them again' : `New sessions can load ${REPORT_PROGRESS_SKILL} and ${CLI_SKILL} in any project or copy`],
  }
}
