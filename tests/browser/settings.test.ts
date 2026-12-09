import { beforeAll, expect, test } from 'vitest'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'changing the upgrade channel saves the selection and includes it under Changed',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/`)
    const channel = page.getByRole(
      'radiogroup',
      { name: 'Upgrade channel' },
    )
    const stable = channel.getByRole(
      'radio',
      {
        name: 'Stable',
        checked: true,
      },
    )
    await stable.waitFor({ state: 'visible' })
    const version = page.getByText(
      'Version and upgrade',
      { exact: true },
    )
    await version.waitFor({ state: 'visible' })
    await page.getByText(/^Version v\d+\.\d+\.\d+/).waitFor({ state: 'visible' })

    const search = page.getByRole(
      'textbox',
      { name: 'Search settings' },
    )
    await search.fill('release tag')
    await version.waitFor({ state: 'hidden' })
    await channel.getByRole(
      'radio',
      { name: 'Canary' },
    ).click()

    await until({
      what: 'upgrade channel to save as canary',
      check: () => othrys.home().settings.settings.upgradeChannel === 'canary',
    })
    await search.clear()
    const changed = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
      .getByRole(
        'button',
        { name: /^Changed/ },
      )
    await changed.click()
    await channel.getByRole(
      'radio',
      { name: 'Stable' },
    ).click()
    await until({
      what: 'upgrade channel to save as stable',
      check: () => othrys.home().settings.settings.upgradeChannel === 'stable',
    })
    await channel.waitFor({ state: 'hidden' })
  },
)

test(
  'Mac distribution settings default off and save independently of the source upgrade channel',
  async () => {
    const sourceChannel = othrys.home().settings.settings.upgradeChannel
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/`)
    const search = page.getByRole(
      'textbox',
      { name: 'Search settings' },
    )
    await search.fill('Mac')
    const refresh = page.getByRole(
      'switch',
      { name: 'Refresh Mac app after source upgrades' },
    )
    await refresh.waitFor({ state: 'visible' })
    expect(await refresh.getAttribute('aria-checked')).toBe('false')
    const updates = page.getByRole(
      'switch',
      { name: 'Automatic Mac app updates' },
    )
    expect(await updates.getAttribute('aria-checked')).toBe('false')
    await refresh.click()
    await updates.click()
    const macChannel = page.getByRole(
      'radiogroup',
      { name: 'Mac app update channel' },
    )
    await macChannel.getByRole(
      'radio',
      { name: 'Canary' },
    )
      .click()
    await until({
      what: 'Mac update settings to save',
      check: () => {
        const settings = othrys.home().settings.settings

        return settings.desktopRefreshOnUpgrade && settings.desktopUpdates && settings.desktopUpdateChannel === 'canary'
      },
    })
    expect(othrys.home().settings.settings.upgradeChannel).toBe(sourceChannel)
    await page.reload()
    await search.fill('Mac')
    await macChannel.getByRole(
      'radio',
      {
        name: 'Canary',
        checked: true,
      },
    ).waitFor({ state: 'visible' })
    expect(await refresh.getAttribute('aria-checked')).toBe('true')
    expect(await updates.getAttribute('aria-checked')).toBe('true')
  },
)

test(
  'a default for new Titans saves from Settings and clears back to the built-in one',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/`)
    await page.getByRole(
      'textbox',
      { name: 'Search settings' },
    ).fill('new titan')
    const effort = page.getByRole(
      'group',
      {
        name: 'Claude Code',
        exact: true,
      },
    ).getByRole(
      'combobox',
      { name: 'Effort' },
    )

    const choose = async ({ name }: { name: string }) => {
      await effort.click()
      await page.getByRole(
        'option',
        {
          name,
          exact: true,
        },
      ).click()
    }

    await choose({ name: 'high' })
    await until({
      what: 'the default effort to save',
      check: () => othrys.home().settings.settings.newTitanDefaults.claude?.effort === 'high',
    })
    await choose({ name: 'Model’s effort' })
    await until({
      what: 'the default effort to clear',
      check: () => othrys.home().settings.settings.newTitanDefaults.claude === undefined,
    })
  },
)

test(
  'pinning a model saves it as that account’s default for new Titans and marks it',
  async () => {
    const titan = await othrys.titan()
    const startingRule = async () => (await titan.owner({
      args: [
        'rule',
        'show',
      ],
    })).document.rules.titan
    const before = await startingRule()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })

    const open = async () => {
      await page.locator('[data-titan-workspace][data-active=true]').getByRole(
        'button',
        { name: /^Model: Claude Code/ },
      )
        .click()
      await page.getByRole(
        'option',
        { name: 'Claude Code' },
      ).getByRole('button')
        .click()
      await page.getByRole(
        'option',
        { name: 'claude:test' },
      ).getByRole('button')
        .click()
    }

    await open()
    await page.getByRole(
      'button',
      { name: /^Set as default for new Titans: .*Haiku/ },
    ).first()
      .click()
    await until({
      what: 'the pinned model to save',
      check: () => /haiku/.test(othrys.home().settings.settings.newTitanDefaults.accounts?.['claude:test']?.model ?? ''),
    })
    expect(await startingRule()).toEqual(before)
    await open()
    await page.getByRole(
      'button',
      { name: /^Default for new Titans: .*Haiku/ },
    ).first()
      .waitFor()
  },
)
