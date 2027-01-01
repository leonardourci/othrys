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
        enterprise_label: z.string().default(''),
        is_using_default_name: z.boolean().default(false),
      }),
    ),
  }),
})

export interface BrowserProfile {
  name: string
  otherNames: string[]
}

interface ProfileNames {
  local: string
  account: string
  isNumbered: boolean
}

const isNamedLikeAccount = ({
  local,
  account,
}: ProfileNames) => local.toLowerCase() === account.toLowerCase()

// KEEP: Chrome's own rule, from ProfileAttributesEntry::GetName: its window titles and its Profiles menu show exactly this name.
function shownName({
  names,
  all,
}: {
  names: ProfileNames
  all: ProfileNames[]
}): string {
  const {
    local,
    account,
    isNumbered,
  } = names

  if (!account) {
    return local
  }

  if (isNamedLikeAccount(names)) {
    return account
  }

  const isShared = all.some(other => other !== names
    && other.account === account
    && (other.isNumbered || isNamedLikeAccount(other)))

  return isNumbered && !isShared ? account : `${account} (${local})`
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

  const known = Object.values(state?.profile.info_cache ?? {}).map(({
    name,
    gaia_name: fullName,
    gaia_given_name: givenName,
    enterprise_label: label,
    is_using_default_name: isDefaultName,
  }) => ({
    local: label || name,
    account: givenName || fullName,
    isNumbered: isDefaultName && !label,
    otherNames: [
      label,
      name,
      fullName,
      givenName,
    ].filter(Boolean),
  }))

  return known.map(names => ({
    name: shownName({
      names,
      all: known,
    }),
    otherNames: names.otherNames,
  }))
}

// KEEP: The name the browser shows comes first: “Ana” is one profile, also when the account of “Ana (Work)” has that name too.
function onlyOneWith({
  profiles,
  fits,
}: {
  profiles: BrowserProfile[]
  fits: ({ name }: { name: string }) => boolean
}): BrowserProfile | undefined {
  const byShownName = profiles.filter(({ name }) => fits({ name }))
  const byOtherName = profiles.filter(({ otherNames }) => otherNames.some(name => fits({ name })))
  const candidates = byShownName.length ? byShownName : byOtherName
  const [
    found,
    ...others
  ] = candidates

  return others.length ? undefined : found
}

export function profileNamed({
  profiles,
  name = '',
}: {
  profiles: BrowserProfile[]
  name?: string
}): BrowserProfile | undefined {
  const asked = folded({ text: name })

  return onlyOneWith({
    profiles,
    fits: ({ name: known }) => folded({ text: known }) === asked,
  })
}

// KEEP: Behind the page's title, which a site chooses, the browser writes its own name and the profile's.
export const profileInTitle = ({
  title,
  profiles,
}: {
  title: string
  profiles: BrowserProfile[]
}): BrowserProfile | undefined => onlyOneWith({
  profiles,
  fits: ({ name }) => title.endsWith(` - ${name}`),
})

// KEEP: The browser's menu shows one of a profile's names, and one that another profile has too could open the wrong one.
export const namesOnlyOf = ({
  profile,
  profiles,
}: {
  profile: BrowserProfile
  profiles: BrowserProfile[]
}): string[] => [
  ...new Set([
    profile.name,
    ...profile.otherNames,
  ]),
].filter(name => profileNamed({
  profiles,
  name,
}) === profile)
