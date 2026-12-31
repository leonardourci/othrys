import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { BrowserProfiles } from './model.ts'
import { parsed } from './parsed.ts'
import { agentProfiles } from './settings.ts'
import { TOLD } from './told.ts'

// KEEP: Where the browsers built on Chromium keep the list of their profiles. Safari, Firefox and Arc keep theirs elsewhere.
const FOLDERS: Record<string, string> = {
  'Google Chrome': 'Google/Chrome',
  'Google Chrome Beta': 'Google/Chrome Beta',
  'Google Chrome Dev': 'Google/Chrome Dev',
  'Google Chrome Canary': 'Google/Chrome Canary',
  Chromium: 'Chromium',
  'Microsoft Edge': 'Microsoft Edge',
  'Brave Browser': 'BraveSoftware/Brave-Browser',
  Vivaldi: 'Vivaldi',
}

const LOCAL_STATE = z.object({
  profile: z.object({
    info_cache: z.record(
      z.string(),
      z.object({
        name: z.string(),
        gaia_name: z.string().default(''),
        gaia_given_name: z.string().default(''),
        is_using_default_name: z.boolean().default(false),
      }),
    ),
  }),
})

interface Profile {
  id: string
  name: string
  // KEEP: What the browser may write behind the title of a window: the name its owner gave, the one of the account, or both.
  titles: string[]
}

// Nothing when the browser's file is not as we know it.
function profilesOf({ app }: { app: string }): Profile[] | undefined {
  const folder = FOLDERS[app]

  if (!folder) {
    return []
  }

  const file = join(
    homedir(),
    'Library/Application Support',
    folder,
    'Local State',
  )

  if (!existsSync(file)) {
    return []
  }

  const state = parsed({
    text: readFileSync(
      file,
      'utf8',
    ),
    schema: LOCAL_STATE,
  })

  return state && Object.entries(state.profile.info_cache).map(([
    id,
    {
      name,
      gaia_name: fullName,
      gaia_given_name: givenName,
      is_using_default_name: isUnnamed,
    },
  ]) => {
    const account = givenName || fullName || name
    const both = account === name ? name : `${account} (${name})`

    return {
      id,
      name: isUnnamed ? account : both,
      titles: [
        name,
        fullName,
        givenName,
        both,
      ].filter(Boolean),
    }
  })
}

export const browsersWithProfiles = (): BrowserProfiles[] => Object.keys(FOLDERS)
  .map(app => ({
    app,
    profiles: (profilesOf({ app }) ?? []).map(({
      id,
      name,
    }) => ({
      id,
      name,
    })),
  }))
  .filter(({ profiles }) => profiles.length)

// KEEP: Behind the page's title, which a site chooses, the browser writes its own name and the profile's.
const profilesNamedIn = ({
  title,
  profiles,
}: {
  title: string
  profiles: Profile[]
}) => profiles.filter(({ titles }) => titles.some(name => title.endsWith(` - ${name}`)))

interface AgentsProfile {
  isIn({ title }: { title: string }): boolean
  // Said when no window opens, and when one is not shown.
  noWindow: string
  notShown: string
}

export function agentsProfile({ app }: { app: string }): AgentsProfile | undefined {
  const profiles = profilesOf({ app })

  if (profiles && profiles.length < 2) {
    return undefined
  }

  const chosen = profiles?.find(({ id }) => id === agentProfiles()[app])

  if (!profiles || !chosen) {
    const why = profiles ? TOLD.noProfile({ app }) : TOLD.unreadableProfiles({ app })

    return {
      isIn: () => false,
      noWindow: why,
      notShown: why,
    }
  }

  return {
    isIn({ title }) {
      const named = profilesNamedIn({
        title,
        profiles,
      })

      return named.length === 1 && named[0] === chosen
    },
    noWindow: TOLD.profileClosed({ name: chosen.name }),
    notShown: TOLD.otherProfile,
  }
}
