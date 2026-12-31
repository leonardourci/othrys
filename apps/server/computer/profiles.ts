import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { BrowserProfiles } from './model.ts'
import { agentProfiles } from './settings.ts'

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

export function profilesOf({ app }: { app: string }): Profile[] {
  const folder = FOLDERS[app]
  const file = join(
    homedir(),
    'Library/Application Support',
    folder ?? '',
    'Local State',
  )

  if (!folder || !existsSync(file)) {
    return []
  }

  const { profile } = LOCAL_STATE.parse(JSON.parse(readFileSync(
    file,
    'utf8',
  )))

  return Object.entries(profile.info_cache).map(([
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
    profiles: profilesOf({ app }).map(({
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

// The profile agents use in a browser, without an id until its owner chose one. Nothing for a browser with a single profile.
export function agentsProfile({ app }: { app: string }) {
  const profiles = profilesOf({ app })

  if (profiles.length < 2) {
    return undefined
  }

  const chosen = profiles.find(({ id }) => id === agentProfiles()[app])

  return {
    id: chosen?.id,
    name: chosen?.name,
    isIn({ title }: { title: string }): boolean {
      const named = profilesNamedIn({
        title,
        profiles,
      })

      return named.length === 1 && named[0] === chosen
    },
  }
}
