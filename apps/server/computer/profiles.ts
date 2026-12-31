import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { parsed } from './parsed.ts'
import { folded } from './windows.ts'

const CHROMIUM_FOLDERS: Record<string, string> = {
  'Google Chrome': 'Google/Chrome',
  'Google Chrome Beta': 'Google/Chrome Beta',
  'Google Chrome Dev': 'Google/Chrome Dev',
  'Google Chrome Canary': 'Google/Chrome Canary',
  Chromium: 'Chromium',
  'Microsoft Edge': 'Microsoft Edge',
  'Brave Browser': 'BraveSoftware/Brave-Browser',
  Vivaldi: 'Vivaldi',
}

// KEEP: The menu bar is in the browser's language: Profiles, Profile, Perfis, Perfiles, Profils, Profili. Where it starts with other letters the agent asks its owner.
export const PROFILES_MENU = /^(?:profi|perfi)/i

const LOCAL_STATE = z.object({
  profile: z.object({
    info_cache: z.record(
      z.string(),
      z.object({
        name: z.string(),
        gaia_name: z.string().default(''),
        gaia_given_name: z.string().default(''),
      }),
    ),
  }),
})

export interface BrowserProfile {
  name: string
  namesInTitle: string[]
}

export function profilesOf({ app }: { app: string }): BrowserProfile[] {
  const folder = CHROMIUM_FOLDERS[app]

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

  return Object.values(state?.profile.info_cache ?? {}).map(({
    name,
    gaia_name: fullName,
    gaia_given_name: givenName,
  }) => {
    const account = givenName || fullName || name
    const both = account === name ? name : `${account} (${name})`

    return {
      name: both,
      namesInTitle: [
        name,
        fullName,
        givenName,
        both,
      ].filter(Boolean),
    }
  })
}

export function profileNamed({
  profiles,
  name = '',
}: {
  profiles: BrowserProfile[]
  name?: string
}): BrowserProfile | undefined {
  const asked = folded({ text: name })
  const [
    named,
    ...others
  ] = profiles.filter(({ namesInTitle }) => namesInTitle
    .some(known => folded({ text: known }) === asked))

  return others.length ? undefined : named
}

// KEEP: Behind the page's title, which a site chooses, the browser writes its own name and the profile's.
export function profileInTitle({
  title,
  profiles,
}: {
  title: string
  profiles: BrowserProfile[]
}): BrowserProfile | undefined {
  const [
    named,
    ...others
  ] = profiles.filter(({ namesInTitle }) => namesInTitle.some(name => title.endsWith(` - ${name}`)))

  return others.length ? undefined : named
}

// KEEP: The browser's menu shows one of a profile's names, and one that another profile has too could open the wrong one.
export const namesOnlyOf = ({
  profile,
  profiles,
}: {
  profile: BrowserProfile
  profiles: BrowserProfile[]
}): string[] => profile.namesInTitle.filter(name => profileNamed({
  profiles,
  name,
}) === profile)
