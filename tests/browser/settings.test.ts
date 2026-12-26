// Runs for: apps/server/cli/version-name.ts, apps/server/settings, apps/web/src/accounts, apps/web/src/agents, apps/web/src/memory, apps/web/src/poleis, apps/web/src/preferences, apps/web/src/settings, apps/web/src/tasks, apps/web/src/upgrade
// Holds: searching for “release tag” finds Upgrade channel. Switching channels saves the shared setting. The Changed filter shows the row on Canary and hides it when Stable is restored. The Settings shortcut opens Settings from the focused composer and closes it back to the chat with the typed draft, and the gear's tooltip names it. After Settings closes, the workspace keeps its cards, scroll position and unsaved new-task form, and every opening and closing is logged. Settings opened over a floating card can be used, and the card comes back with its unsent text.
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { logsDir } from '#core/diagnostics.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'
import { editSettings, savedSettings } from '../setup/settings-file.ts'
import { nextFrames, openTitan } from './page.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

test(
  'changing the upgrade channel saves the selection',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/about/`)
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
    await page.getByText(/^Version (?:v\d+\.\d+\.\d+|Canary .+ \(canary-\d{4}-\d{2}-\d{2}-\d{4})/).waitFor({ state: 'visible' })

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
    await channel.getByRole(
      'radio',
      { name: 'Stable' },
    ).click()
    await until({
      what: 'upgrade channel to save as stable',
      check: () => othrys.home().settings.settings.upgradeChannel === 'stable',
    })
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
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/`)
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
      check: () => /haiku/.test(othrys.home().settings.settings.titanDefaults.accounts?.['claude:test']?.model ?? ''),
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

test(
  'numeric settings sliders keep their tracks fixed as text sizes change',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/`)
    await page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    ).getByRole(
      'button',
      {
        name: 'Appearance',
        exact: true,
      },
    )
      .click()
    await page.evaluate(() => document.fonts.ready)

    for (const width of [
      390,
      1280,
    ]) {
      await page.setViewportSize({
        width,
        height: 900,
      })

      for (const name of [
        'Interface text size',
        'Chat text size',
      ]) {
        const slider = page.getByRole(
          'slider',
          {
            name,
            exact: true,
          },
        )
        const field = page.getByRole(
          'textbox',
          {
            name: `${name} value`,
            exact: true,
          },
        )
        const initial = await field.inputValue()
        const before = await slider.boundingBox()
        expect(before).not.toBeNull()

        try {
          for (const key of [
            'Home',
            'End',
          ]) {
            await slider.press(key)
            await expect.poll(() => slider.locator('xpath=ancestor::div[@aria-busy]').getAttribute('aria-busy')).toBe('false')
            const after = await slider.boundingBox()
            expect(after).not.toBeNull()
            expect(after!.x).toBeCloseTo(
              before!.x,
              1,
            )
            expect(after!.width).toBeCloseTo(
              before!.width,
              1,
            )
          }
        } finally {
          await field.fill(initial)
          await field.press('Tab')
          await expect.poll(() => slider.locator('xpath=ancestor::div[@aria-busy]').getAttribute('aria-busy')).toBe('false')
        }
      }
    }
  },
)

test(
  'Settings shows one section at a time with its own link, reopens on the last one, and lists sections first on a phone',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const base = `http://127.0.0.1:${othrys.port()}/settings/`
    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
    const theme = page.getByRole(
      'radiogroup',
      { name: 'Theme' },
    )
    const focus = page.getByRole(
      'switch',
      { name: 'Focus mode' },
    )

    await page.goto(base)
    await page.getByRole(
      'region',
      {
        name: 'Poleis and projects',
        exact: true,
      },
    ).getByRole(
      'button',
      { name: /^Your preferences/ },
    )
      .waitFor({ state: 'visible' })

    await page.goto(`${base}appearance/`)
    await theme.waitFor({ state: 'visible' })
    expect(await focus.count()).toBe(0)

    await page.goto(base)
    await theme.waitFor({ state: 'visible' })

    const otherTab = await page.context().newPage()
    await otherTab.goto(`${base}cards/`)
    await otherTab.getByRole(
      'switch',
      { name: 'Focus mode' },
    ).waitFor({ state: 'visible' })
    await otherTab.close()
    const search = page.getByRole(
      'textbox',
      { name: 'Search settings' },
    )
    await search.fill('focus mode')
    await focus.waitFor({ state: 'visible' })
    await search.clear()
    await theme.waitFor({ state: 'visible' })

    await sections.getByRole(
      'button',
      { name: 'Appearance' },
    ).click()
    await page.waitForURL(`${base}appearance/`)
    await sections.getByRole(
      'button',
      { name: 'Cards and chat' },
    ).click()
    await focus.waitFor({ state: 'visible' })
    await theme.waitFor({ state: 'hidden' })
    expect(page.url()).toBe(`${base}cards/`)

    await page.reload()
    await focus.waitFor({ state: 'visible' })

    await search.fill('focus mode')
    await theme.waitFor({ state: 'hidden' })
    await page.goBack()
    await theme.waitFor({ state: 'visible' })
    expect(await search.inputValue()).toBe('')
    await page.goForward()
    await focus.waitFor({ state: 'visible' })

    await page.goto(base)
    await focus.waitFor({ state: 'visible' })

    await page.setViewportSize({
      width: 390,
      height: 800,
    })
    await page.goto(base)
    const appearance = sections.getByRole(
      'button',
      {
        name: 'Appearance',
        exact: true,
      },
    )
    await appearance.waitFor({ state: 'visible' })
    await focus.waitFor({ state: 'hidden' })

    await appearance.click()
    await theme.waitFor({ state: 'visible' })
    await sections.waitFor({ state: 'hidden' })
    await page.getByRole(
      'button',
      { name: 'Back to Settings' },
    ).click()
    await sections.waitFor({ state: 'visible' })
    await theme.waitFor({ state: 'hidden' })

    await search.pressSequentially('focus mode')
    expect(await search.inputValue()).toBe('focus mode')
    await focus.waitFor({ state: 'visible' })
    await page.getByRole(
      'button',
      { name: 'Back to Settings' },
    ).click()
    await appearance.waitFor({ state: 'visible' })
    expect(await search.inputValue()).toBe('')
    await focus.waitFor({ state: 'hidden' })
  },
)

test(
  'on a phone no settings page moves sideways, and a switch that is off has no word that says it is on',
  async () => {
    const titan = await othrys.titan()
    const longFolder = `${homedir()}/${'a-long-folder-name/'.repeat(6)}claude`
    await titan.owner({
      args: [
        'account',
        'set',
        'claude:long',
        '--provider',
        'claude',
        '--folder',
        longFolder,
      ],
    })
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        delete document.accounts['claude:long']
      },
    }))
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
    })

    const texts = {
      models: longFolder.replace(
        homedir(),
        '~',
      ),
      poleis: 'Attached projects',
      cards: 'Focus mode',
      about: 'Version and upgrade',
    }

    for (const [
      section,
      text,
    ] of Object.entries(texts)) {
      await page.goto(`http://127.0.0.1:${othrys.port()}/settings/${section}/`)
      const content = page.locator('.settings-content')
      await content.getByText(
        text,
        { exact: true },
      ).first()
        .waitFor()
      await content.hover()
      await page.mouse.wheel(
        200,
        0,
      )
      await nextFrames({
        page,
        count: 2,
      })
      expect(await content.evaluate(element => element.scrollLeft)).toBe(0)
      const switches = await content.getByRole('switch').allInnerTexts()
      expect(switches.filter(Boolean)).toEqual([])
    }
  },
)

test(
  'resets ask before going back to the default, and Reset all leaves once nothing differs',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/appearance/`)
    const resetAll = page.getByRole(
      'button',
      { name: /^Reset all/ },
    )
    const theme = page.getByRole(
      'radiogroup',
      { name: 'Theme' },
    )
    await theme.waitFor({ state: 'visible' })

    await theme.getByRole(
      'radio',
      { name: 'Dark' },
    ).click()
    await resetAll.waitFor({ state: 'visible' })

    const resetTheme = page.getByRole(
      'button',
      {
        name: 'Reset to default (system)',
        exact: true,
      },
    )
    const themeName = await page.getByText(
      'Theme',
      { exact: true },
    ).boundingBox()
    const resetButton = await resetTheme.boundingBox()

    if (!themeName || !resetButton) {
      throw new Error('Missing Theme name or reset button')
    }

    expect(resetButton.x).toBeGreaterThanOrEqual(themeName.x + themeName.width)
    expect(resetButton.y).toBeLessThan(themeName.y + themeName.height)
    expect(resetButton.y + resetButton.height).toBeGreaterThan(themeName.y)
    const fill = () => resetTheme.evaluate(element => getComputedStyle(element).backgroundColor)
    const resting = await fill()
    await resetTheme.hover()
    expect(await resetTheme.evaluate(element => element.matches(':hover'))).toBe(true)
    await expect.poll(fill).not.toBe(resting)
    await page.getByRole(
      'tooltip',
      {
        name: 'Reset to default (system)',
        exact: true,
      },
    ).waitFor({ state: 'visible' })
    await resetTheme.click()
    await page.getByText('It goes back to its default: system.').waitFor({ state: 'visible' })
    await page.getByRole(
      'button',
      {
        name: 'Keep',
        exact: true,
      },
    ).click()
    await theme.getByRole(
      'radio',
      {
        name: 'Dark',
        checked: true,
      },
    ).waitFor({ state: 'visible' })

    const system = theme.getByRole(
      'radio',
      {
        name: 'System',
        checked: true,
      },
    )
    await resetTheme.click()
    await page.getByRole('dialog').getByRole(
      'button',
      {
        name: 'Reset',
        exact: true,
      },
    )
      .click()
    await system.waitFor({ state: 'visible' })
    await resetTheme.waitFor({ state: 'hidden' })

    await theme.getByRole(
      'radio',
      { name: 'Dark' },
    ).click()
    await resetAll.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole(
      'button',
      { name: 'Keep' },
    ).click()
    await resetTheme.waitFor({ state: 'visible' })
    await resetAll.click()
    await dialog.getByRole(
      'button',
      {
        name: 'Reset all',
        exact: true,
      },
    ).click()
    await system.waitFor({ state: 'visible' })
    await resetAll.waitFor({ state: 'hidden' })

    const layout = () => titan.owner({
      args: [
        'layout',
        'show',
      ],
    })
    const defaultWidth = (await layout()).defaults.titan
    const savedWidth = defaultWidth + 40
    await titan.owner({
      args: [
        'titan',
        'resize',
        '--width',
        String(savedWidth),
      ],
    })
    await page.getByRole(
      'button',
      {
        name: 'Layout',
        exact: true,
      },
    ).click()
    const resetWidths = page.getByRole(
      'button',
      { name: 'Reset widths in every Titan' },
    )
    await resetWidths.click()
    await dialog.getByRole(
      'button',
      { name: 'Keep' },
    ).click()
    expect((await layout()).widths.titan).toBe(savedWidth)
    await resetWidths.click()
    await dialog.getByRole(
      'button',
      {
        name: 'Reset',
        exact: true,
      },
    ).click()
    await expect.poll(async () => (await layout()).widths.titan).toBe(defaultWidth)
  },
)

test(
  'changing only a Mac app setting shows Reset all, and resetting restores it',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/about/`)
    const updates = page.getByRole(
      'switch',
      { name: 'Automatic Mac app updates' },
    )
    await updates.waitFor({ state: 'visible' })

    const resetAll = page.getByRole(
      'button',
      { name: /^Reset all/ },
    )

    if (await resetAll.isVisible()) {
      await resetAll.click()
      await page.getByRole('dialog').getByRole(
        'button',
        {
          name: 'Reset all',
          exact: true,
        },
      )
        .click()
      await resetAll.waitFor({ state: 'hidden' })
    }

    await updates.click()
    await until({
      what: 'Mac updates to save as on',
      check: () => othrys.home().settings.settings.desktopUpdates,
    })
    await resetAll.waitFor({ state: 'visible' })
    await page.locator(
      '.setting-row',
      { has: updates },
    )
      .getByRole(
        'button',
        { name: /^Reset to default/ },
      )
      .click()
    await page.getByRole(
      'button',
      {
        name: 'Reset',
        exact: true,
      },
    ).click()
    await until({
      what: 'Mac updates to reset to off',
      check: () => !othrys.home().settings.settings.desktopUpdates,
    })
    await resetAll.waitFor({ state: 'hidden' })
  },
)

test(
  'search groups section and description matches, and clearing returns to the previous section',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/appearance/`)
    const theme = page.getByRole(
      'radiogroup',
      { name: 'Theme' },
    )
    await theme.waitFor({ state: 'visible' })
    const search = page.getByRole(
      'textbox',
      { name: 'Search settings' },
    )
    await search.fill('access')
    await page.getByRole(
      'region',
      {
        name: 'Access',
        exact: true,
      },
    ).getByText(
      'Allowed host names',
      { exact: true },
    )
      .waitFor({ state: 'visible' })

    await search.fill('card')
    await page.getByRole(
      'region',
      {
        name: 'Cards and chat',
        exact: true,
      },
    ).getByText(
      'Hide Done cards',
      { exact: true },
    )
      .waitFor({ state: 'visible' })

    await search.fill('Debugging')
    const debugging = page.getByRole(
      'region',
      { name: 'Debugging Othrys' },
    )

    for (const label of [
      'Logging',
      'Keep logs for',
      'Log size limit',
    ]) {
      await debugging.getByText(
        label,
        { exact: true },
      ).waitFor({ state: 'visible' })
    }

    await theme.waitFor({ state: 'hidden' })

    await search.clear()
    await theme.waitFor({ state: 'visible' })
    await page.getByText(
      'Log size limit',
      { exact: true },
    ).waitFor({ state: 'hidden' })
  },
)

test(
  'Access adds a host name with its + and takes one away with its cross, each saved at once, and refuses what is not a host name',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/access/`)
    const add = page.getByRole(
      'button',
      {
        name: 'Add host name',
        exact: true,
      },
    )
    const field = page.getByRole(
      'combobox',
      {
        name: 'Host name',
        exact: true,
      },
    )
    const allowedHosts = () => savedSettings().global.allowedHosts ?? []

    await add.click()
    await field.fill('https://mac')
    await page.getByText('This is not a host name.').waitFor()
    await field.press('Enter')
    expect(allowedHosts()).toEqual([])

    await field.fill('Mac.example.ts.net')
    await field.press('Enter')
    await expect.poll(allowedHosts).toEqual(['mac.example.ts.net'])

    await add.click()
    await field.fill('studio.example.ts.net')
    await field.press('Enter')
    await expect.poll(allowedHosts).toEqual([
      'mac.example.ts.net',
      'studio.example.ts.net',
    ])

    await page.getByRole(
      'button',
      {
        name: 'Remove mac.example.ts.net',
        exact: true,
      },
    ).click()
    await expect.poll(allowedHosts).toEqual(['studio.example.ts.net'])
  },
)

test(
  'the search count stays on the input’s line for one match, many matches and none, and highlights only the matched word',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/appearance/`)
    const search = page.getByRole(
      'textbox',
      { name: 'Search settings' },
    )
    await search.waitFor({ state: 'visible' })
    const searchBar = page.getByRole(
      'search',
      { name: 'Search settings' },
    )

    for (const [
      query,
      text,
    ] of [
        [
          'dark',
          /^1 match$/,
        ],
        [
          'd',
          /^\d\d matches$/,
        ],
        [
          'zzzz',
          /^0 matches$/,
        ],
      ] as const) {
      await search.fill(query)
      const count = searchBar.getByText(text)
      await count.waitFor({ state: 'visible' })
      const field = await search.boundingBox()
      const status = await count.boundingBox()

      if (!field || !status) {
        throw new Error(`Missing search input or count for "${query}"`)
      }

      expect(status.y).toBeGreaterThanOrEqual(field.y - 2)
      expect(status.y + status.height).toBeLessThanOrEqual(field.y + field.height + 2)
      expect(status.x).toBeGreaterThanOrEqual(field.x + field.width)

      if (query === 'dark') {
        expect(await page.locator('mark').allTextContents()).toEqual(['dark'])
      }
    }
  },
)

test(
  'hovering the enabled Reset all confirm button keeps its gold fill and dark label in both themes',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/about/`)
    const updates = page.getByRole(
      'switch',
      { name: 'Automatic Mac app updates' },
    )
    await updates.waitFor({ state: 'visible' })

    if (await updates.getAttribute('aria-checked') !== 'true') {
      await updates.click()
    }

    await until({
      what: 'Mac updates to save as on',
      check: () => othrys.home().settings.settings.desktopUpdates,
    })
    await page.getByRole(
      'button',
      { name: /^Reset all/ },
    ).click()
    const confirm = page.getByRole(
      'dialog',
      { name: 'Reset all settings?' },
    ).getByRole(
      'button',
      { name: 'Reset all' },
    )
    await confirm.waitFor({ state: 'visible' })
    expect(await confirm.isEnabled()).toBe(true)
    const colors = () => confirm.evaluate(element => {
      const style = getComputedStyle(element)

      return {
        fill: style.backgroundColor,
        label: style.color,
      }
    })

    for (const theme of [
      'light',
      'dark',
    ]) {
      await titan.owner({
        args: [
          'view',
          'set',
          '--json',
          JSON.stringify({ theme }),
        ],
      })
      await until({
        what: `the ${theme} theme`,
        check: async () => await page.locator('html').getAttribute('data-theme') === theme,
      })
      await page.mouse.move(
        1,
        1,
      )
      const resting = await colors()
      const primary = await page.evaluate(() => {
        const sample = document.createElement('span')
        sample.style.backgroundColor = 'var(--color-gold-fill)'
        sample.style.color = 'var(--color-gold-ink)'
        document.body.append(sample)
        const style = getComputedStyle(sample)
        const expected = {
          fill: style.backgroundColor,
          label: style.color,
        }
        sample.remove()

        return expected
      })
      expect(resting).toEqual(primary)
      await confirm.hover()
      expect(await confirm.evaluate(element => element.matches(':hover'))).toBe(true)
      expect(await colors()).toEqual(resting)
    }

    await confirm.click()
    await until({
      what: 'Mac updates to reset to off',
      check: () => !othrys.home().settings.settings.desktopUpdates,
    })
  },
)

test(
  'Settings Models edits accounts and levels in place, moves models by menu and by mouse, and sends old links to Models',
  async () => {
    const titan = await othrys.titan()
    const previous = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = previous.accounts
        document.dispatch = previous.dispatch
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          ...document.dispatch.levels,
          hard: {
            effort: 'medium',
            models: [
              { harness: 'claude' },
              { harness: 'codex' },
            ],
          },
          simple: {
            effort: 'medium',
            models: [{ harness: 'codex' }],
          },
          premium: {
            effort: 'medium',
            models: [{ harness: 'codex' }],
          },
        }
      },
    })
    const levels = () => savedSettings().dispatch.levels ?? {}
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1280,
        height: 1000,
      },
      reducedMotion: true,
    })
    onTestFinished(() => page.close())

    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/accounts/`)
    const models = page.locator('#settings-models')
    await models.getByRole(
      'heading',
      { name: 'Models' },
    ).waitFor()

    await models.getByRole(
      'button',
      { name: 'Edit claude:test' },
    ).click()
    await models.getByLabel('Account name').fill('claude:main')
    await models.getByLabel('Account name').press('Enter')
    await until({
      what: 'the account renamed in place',
      check: () => savedSettings().accounts['claude:test']?.label === 'claude:main',
    })

    const hard = models.locator('.level-row[data-level="hard"]')
    const simple = models.locator('.level-row[data-level="simple"]')
    await hard.locator('.model-chip').first()
      .waitFor()

    await hard.getByRole(
      'button',
      { name: /^default model on claude:main: account, levels and order/ },
    ).click()
    await page.getByRole(
      'button',
      { name: /^Level premium/ },
    ).click()
    await until({
      what: 'the hard model added to premium from its menu',
      check: () => levels().premium?.models.length === 2,
    })

    const chip = hard.locator('[data-drag-chip]').first()
    const from = await chip.boundingBox()
    const to = await simple.boundingBox()
    await page.mouse.move(
      from!.x + 8,
      from!.y + from!.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      from!.x + 30,
      from!.y + 20,
      { steps: 5 },
    )
    await page.mouse.move(
      to!.x + to!.width - 20,
      to!.y + to!.height - 10,
      { steps: 10 },
    )
    await page.mouse.up()
    await until({
      what: 'the dragged model saved in simple and gone from hard',
      check: () => levels().simple?.models.length === 2 && levels().hard?.models.length === 1,
    })

    const account = models.locator('[data-account="codex:test"] [data-drag-chip]')
    const accountBox = await account.boundingBox()
    const medium = await models.locator('.level-row[data-level="medium"]').boundingBox()
    await page.mouse.move(
      accountBox!.x + 8,
      accountBox!.y + accountBox!.height / 2,
    )
    await page.mouse.down()
    await page.mouse.move(
      accountBox!.x + 30,
      accountBox!.y + 20,
      { steps: 5 },
    )
    await page.mouse.move(
      medium!.x + medium!.width - 20,
      medium!.y + medium!.height - 10,
      { steps: 10 },
    )
    await page.mouse.up()
    await models.getByRole(
      'group',
      { name: 'Which model on codex:test?' },
    ).waitFor()
  },
)

const MODELS_WITH_OWN_HARNESS_ACCOUNT_PAIR = {
  'opus': { harness: 'claude' as const },
  'sonnet': {
    harness: 'claude' as const,
    account: 'claude:test',
  },
  'gpt-6-luna': { harness: 'codex' as const },
  'gpt-6.1-sol': {
    harness: 'codex' as const,
    account: 'codex:test',
  },
}

type LevelModel = keyof typeof MODELS_WITH_OWN_HARNESS_ACCOUNT_PAIR

const levelOf = ({ models }: { models: LevelModel[] }) => ({
  effort: 'medium',
  models: models.map(model => ({
    ...MODELS_WITH_OWN_HARNESS_ACCOUNT_PAIR[model],
    model,
  })),
})

const setLevels = ({
  hard,
  simple,
}: {
  hard: LevelModel[]
  simple?: LevelModel[]
}) => editSettings({
  change: ({ document }) => {
    document.dispatch.levels = {
      ...document.dispatch.levels,
      hard: levelOf({ models: hard }),
    }

    if (simple) {
      document.dispatch.levels.simple = levelOf({ models: simple })
    }
  },
})

const modelsIn = ({ level }: { level: 'hard' | 'simple' }) => {
  const saved = savedSettings().dispatch.levels?.[level]

  return saved?.models.map(({ model }) => model).join()
}

const openLevels = async ({
  levels,
  beforeLoad,
}: {
  levels: Parameters<typeof setLevels>[0]
  beforeLoad?({ page }: { page: Page }): Promise<void>
}) => {
  const titan = await othrys.titan()
  const { dispatch } = savedSettings()
  onTestFinished(() => editSettings({
    change: ({ document }) => {
      document.dispatch = dispatch
    },
  }))
  setLevels(levels)
  const page = await openTitan({
    port: othrys.port(),
    titanId: titan.id,
    viewport: {
      width: 1280,
      height: 1000,
    },
    reducedMotion: true,
    beforeLoad,
  })
  onTestFinished(() => page.close())
  await page.goto(`http://127.0.0.1:${othrys.port()}/settings/accounts/`)

  return {
    page,
    chip: ({
      level,
      model,
    }: {
      level: 'hard' | 'simple'
      model: LevelModel
    }) => page.locator(`#settings-models .level-row[data-level="${level}"] .model-chip[data-model="${model}"]`),
    says: ({ text }: { text: string }) => page.getByText(text).filter({ visible: true })
      .first()
      .waitFor(),
  }
}

test(
  'a model removed on a page that has not heard of a change to its level is the one that goes, and one already gone changes nothing and says so',
  async () => {
    let hearsChanges = true
    const {
      chip,
      says,
    } = await openLevels({
      levels: {
        hard: [
          'opus',
          'sonnet',
        ],
      },
      beforeLoad: async ({ page }) => {
        await page.routeWebSocket(
          /\/ws(\?|$)/,
          socket => {
            const server = socket.connectToServer()
            server.onMessage(message => {
              if (hearsChanges || JSON.parse(String(message)).type !== 'home.delta') {
                socket.send(message)
              }
            })
          },
        )
      },
    })
    const remove = ({ model }: { model: LevelModel }) => chip({
      level: 'hard',
      model,
    }).getByRole(
      'button',
      { name: /^Remove / },
    )
      .click()
    await chip({
      level: 'hard',
      model: 'opus',
    }).waitFor()
    hearsChanges = false

    setLevels({
      hard: [
        'gpt-6-luna',
        'sonnet',
      ],
    })
    await remove({ model: 'opus' })
    await says({ text: 'opus is no longer in hard' })
    expect(modelsIn({ level: 'hard' })).toBe('gpt-6-luna,sonnet')

    setLevels({
      hard: [
        'sonnet',
        'opus',
        'gpt-6-luna',
      ],
    })
    await remove({ model: 'gpt-6-luna' })
    await until({
      what: 'the removed model to leave the level',
      check: () => modelsIn({ level: 'hard' }) === 'sonnet,opus',
    })
  },
)

test(
  'a model dragged while its level changes is the one that lands, and one taken away meanwhile changes nothing and says so',
  async () => {
    const {
      page,
      chip,
      says,
    } = await openLevels({
      levels: {
        hard: [
          'opus',
          'sonnet',
        ],
        simple: ['gpt-6-luna'],
      },
    })

    const pointOn = async ({
      level,
      model,
    }: {
      level: 'hard' | 'simple'
      model: LevelModel
    }) => {
      const box = await chip({
        level,
        model,
      }).boundingBox()

      if (!box) {
        throw new Error(`${model} must be laid out in ${level}`)
      }

      return {
        x: box.x + 8,
        y: box.y + box.height / 2,
      }
    }

    const lift = async ({ model }: { model: LevelModel }) => {
      const {
        x,
        y,
      } = await pointOn({
        level: 'hard',
        model,
      })
      await page.mouse.move(
        x,
        y,
      )
      await page.mouse.down()
      await page.mouse.move(
        x + 12,
        y,
        { steps: 3 },
      )
    }

    const dropBeforeLuna = async () => {
      const {
        x,
        y,
      } = await pointOn({
        level: 'simple',
        model: 'gpt-6-luna',
      })
      await page.mouse.move(
        x,
        y,
        { steps: 5 },
      )
      await page.locator('[data-drop-before]').filter({ has: page.locator('[data-model="gpt-6-luna"]') })
        .waitFor()
      await page.mouse.up()
    }

    await chip({
      level: 'simple',
      model: 'gpt-6-luna',
    }).waitFor()
    await lift({ model: 'opus' })
    setLevels({
      hard: [
        'gpt-6.1-sol',
        'sonnet',
        'opus',
      ],
    })
    await chip({
      level: 'hard',
      model: 'gpt-6.1-sol',
    }).waitFor()
    await dropBeforeLuna()
    await until({
      what: 'the dragged model to land in the other level',
      check: () => modelsIn({ level: 'simple' }) === 'opus,gpt-6-luna' && modelsIn({ level: 'hard' }) === 'gpt-6.1-sol,sonnet',
    })

    await chip({
      level: 'hard',
      model: 'opus',
    }).waitFor({ state: 'detached' })
    await lift({ model: 'sonnet' })
    setLevels({ hard: ['gpt-6.1-sol'] })
    await chip({
      level: 'hard',
      model: 'sonnet',
    }).waitFor({ state: 'detached' })
    await dropBeforeLuna()
    await says({ text: 'sonnet is no longer in hard' })
    expect(modelsIn({ level: 'simple' })).toBe('opus,gpt-6-luna')
    expect(modelsIn({ level: 'hard' })).toBe('gpt-6.1-sol')
  },
)

test(
  'on a phone a finger just above a model opens its menu, and one just above its cross removes it',
  async () => {
    const titan = await othrys.titan()
    const previous = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.dispatch = previous.dispatch
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.levels = {
          ...document.dispatch.levels,
          hard: {
            effort: 'medium',
            models: [
              { harness: 'claude' },
              { harness: 'codex' },
            ],
          },
        }
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 390,
        height: 844,
      },
      touch: true,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())

    await page.goto(`http://127.0.0.1:${othrys.port()}/settings/accounts/`)
    const chip = page.locator('.level-row[data-level="hard"] .model-chip').first()

    const pressAbove = async ({ name }: { name: RegExp }) => {
      const control = chip.getByRole(
        'button',
        { name },
      )
      await control.scrollIntoViewIfNeeded()
      const controlBox = await control.boundingBox()
      const chipBox = await chip.boundingBox()
      // KEEP: a tap snaps to the nearest control in Chrome; a click lands on the exact point.
      await page.mouse.click(
        controlBox!.x + controlBox!.width / 2,
        chipBox!.y - 2,
      )
    }

    await pressAbove({ name: /account, levels and order/ })
    await page.getByRole(
      'button',
      { name: 'Try later' },
    ).waitFor()
    await page.keyboard.press('Escape')

    await pressAbove({ name: /^Remove default model/ })
    await until({
      what: 'the model removed from hard',
      check: () => savedSettings().dispatch.levels?.hard?.models.length === 1,
    })
  },
)

test(
  'Settings Models lists settings-defined command agents as configured in settings.json without edits, and adding a login keeps the default logins',
  async () => {
    const titan = await othrys.titan()
    const previous = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.accounts = previous.accounts
        document.dispatch = previous.dispatch
        document.global.agents = previous.global.agents
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.accounts = {}
        document.dispatch.main = undefined
        document.global.agents = {
          settingscli: {
            label: 'Settings-defined CLI',
            command: [
              'printf',
              'synthetic',
            ],
            models: ['tiny'],
          },
        }
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    onTestFinished(() => page.close())

    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/models/`)
    const accounts = page.locator('#settings-models').getByRole(
      'region',
      {
        name: 'Accounts',
        exact: true,
      },
    )
    const commandAgent = accounts.locator('[data-account="agent:settingscli"]')

    const commandAgentIsReadOnly = async () => {
      await commandAgent.getByText(
        'Settings-defined CLI',
        { exact: true },
      ).waitFor()
      await commandAgent.getByText(
        'Configured in settings.json',
        { exact: true },
      ).waitFor()
      expect(await commandAgent.getByRole('button').count()).toBe(0)
    }

    await commandAgentIsReadOnly()

    for (const login of [
      'claude:default',
      'codex:default',
      'pi:default',
    ]) {
      await accounts.getByText(
        login,
        { exact: true },
      ).waitFor()
    }

    await accounts.getByRole(
      'button',
      {
        name: 'Add account',
        exact: true,
      },
    ).click()
    expect(await accounts.getByRole(
      'button',
      {
        name: 'Add account',
        exact: true,
      },
    ).isDisabled()).toBe(true)
    await accounts.getByRole(
      'combobox',
      {
        name: 'Account provider',
        exact: true,
      },
    ).click()
    await page.getByRole(
      'option',
      {
        name: 'Claude Code',
        exact: true,
      },
    ).waitFor()
    expect(await page.getByRole(
      'option',
      {
        name: 'Command agent',
        exact: true,
      },
    ).count()).toBe(0)
    await page.keyboard.press('Escape')
    await accounts.getByRole(
      'textbox',
      {
        name: 'Account name',
        exact: true,
      },
    ).fill('Named native login')
    const folder = accounts.getByRole(
      'textbox',
      {
        name: 'Home folder',
        exact: true,
      },
    )
    await folder.fill(process.env.CLAUDE_CONFIG_DIR!)
    await folder.press('Enter')
    await until({
      what: 'the named login saves alongside the implicit native logins',
      check: () => Object.values(savedSettings().accounts).some(account => account.label === 'Named native login'),
    })
    expect(savedSettings().accounts).toMatchObject({
      'claude:default': { provider: 'claude' },
      'codex:default': { provider: 'codex' },
      'pi:default': { provider: 'pi' },
    })
    await accounts.getByRole(
      'button',
      {
        name: 'Edit Named native login',
        exact: true,
      },
    ).waitFor()
    await commandAgentIsReadOnly()

    await page.getByRole(
      'button',
      {
        name: 'Close Settings',
        exact: true,
      },
    ).click()
    await page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'button',
      { name: /^Model: / },
    )
      .click()
    const providers = page.getByRole(
      'listbox',
      {
        name: 'Providers',
        exact: true,
      },
    )

    for (const provider of [
      'Claude Code',
      'Codex',
      'Pi',
    ]) {
      await providers.getByRole(
        'button',
        {
          name: provider,
          exact: true,
        },
      ).waitFor()
    }
  },
)

test(
  'Mod+, opens Settings from the focused composer and closes it back to the chat with the draft kept, and the gear names the shortcut',
  async () => {
    const titan = await othrys.titan()
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const composer = page.locator('[data-titan-workspace][data-active=true]').getByRole(
      'textbox',
      {
        name: 'Reply to Titan',
        exact: true,
      },
    )
    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
    await page.getByRole(
      'button',
      {
        name: 'Settings',
        exact: true,
      },
    ).hover()
    await page.getByRole('tooltip').filter({ hasText: /^Settings (⌘|Ctrl\+),$/ })
      .waitFor()
    await composer.click()
    await page.keyboard.type('Half a thought')
    await page.keyboard.press('ControlOrMeta+Comma')
    await sections.waitFor()
    await page.keyboard.press('ControlOrMeta+Comma')
    await sections.waitFor({ state: 'detached' })
    await until({
      what: 'the typed draft back in the chat composer',
      check: async () => await composer.textContent() === 'Half a thought',
    })
    await page.getByRole(
      'button',
      {
        name: 'Memory',
        exact: true,
      },
    ).click()
    await sections.waitFor()
    expect(new URL(page.url()).pathname).toBe('/settings/poleis/')
    await page.keyboard.press('ControlOrMeta+Comma')
    await sections.waitFor({ state: 'detached' })
    await page.goto(`${new URL(page.url()).href}memory/`)
    await page.waitForURL('**/settings/poleis/')
  },
)

test(
  'Settings Models shows a routine helper list as its models, and removing one keeps the list and its effort for every Titan',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    await titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({
          helper: {
            effort: 'low',
            models: [
              {
                harness: 'claude',
                model: 'claude-haiku-5-5',
              },
              {
                harness: 'codex',
                model: 'gpt-6-luna',
              },
            ],
          },
        }),
      ],
    })
    onTestFinished(async () => {
      for (const each of [
        titan,
        other,
      ]) {
        await each.owner({
          args: [
            'settings',
            'set',
            '--json',
            JSON.stringify({ helper: 'auto' }),
          ],
        })
      }
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())

    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/models/`)
    const helper = page.getByRole(
      'region',
      { name: 'Routine helper' },
    )
    await helper.getByText(
      'haiku-5-5',
      { exact: true },
    ).waitFor()
    await helper.getByRole(
      'button',
      { name: 'Remove haiku-5-5 from the routine helper' },
    ).click()
    await until({
      what: 'the helper list saved without the removed model in both Titans',
      check: () => [
        titan,
        other,
      ].every(each => {
        const saved = savedSettings().titans[each.id]?.helper

        return typeof saved === 'object' && 'models' in saved && saved.effort === 'low'
          && saved.models.length === 1 && saved.models[0]!.model === 'gpt-6-luna'
      }),
    })
  },
)

test(
  'while dispatch.helper runs for every Titan, Settings Models shows that helper and changes it',
  async () => {
    const titan = await othrys.titan()
    const { dispatch } = savedSettings()
    onTestFinished(() => editSettings({
      change: ({ document }) => {
        document.dispatch = dispatch
      },
    }))
    editSettings({
      change: ({ document }) => {
        document.dispatch.helper = {
          effort: 'low',
          models: [
            {
              harness: 'claude',
              model: 'claude-haiku-5-5',
            },
            {
              harness: 'codex',
              model: 'gpt-6-luna',
            },
          ],
        }
      },
    })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      reducedMotion: true,
    })
    onTestFinished(() => page.close())
    await page.goto(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/settings/models/`)
    const helper = page.getByRole(
      'region',
      { name: 'Routine helper' },
    )
    const remove = ({ model }: { model: string }) => helper.getByRole(
      'button',
      { name: `Remove ${model} from the routine helper` },
    ).click()
    const saved = () => savedSettings().dispatch.helper

    await remove({ model: 'haiku-5-5' })
    await until({
      what: 'the removed model to leave the helper that runs',
      check: () => JSON.stringify(saved()) === JSON.stringify({
        effort: 'low',
        models: [
          {
            harness: 'codex',
            model: 'gpt-6-luna',
          },
        ],
      }),
    })
    await remove({ model: 'gpt-6-luna' })
    await until({
      what: 'the helper without models to be automatic',
      check: () => saved() === 'auto',
    })

    await helper.getByRole(
      'button',
      { name: /^Choose the routine helper/ },
    ).click()

    for (const name of [
      'Claude Code',
      'claude:test',
      /Haiku/,
    ]) {
      await page.getByRole(
        'option',
        { name },
      ).first()
        .getByRole('button')
        .click()
    }

    await until({
      what: 'the chosen model to be the helper that runs',
      check: () => typeof saved() === 'object',
    })
    expect(saved()).toEqual({
      effort: 'medium',
      models: [
        {
          harness: 'claude',
          model: expect.stringMatching(/haiku/),
          account: 'claude:test',
        },
      ],
    })
    expect(savedSettings().titans[titan.id]?.helper).toBe('off')
  },
)

const pageFlows = ({ titanId }: { titanId: string }) => readdirSync(logsDir())
  .filter(file => file.endsWith('.jsonl'))
  .flatMap(file => readFileSync(
    join(
      logsDir(),
      file,
    ),
    'utf8',
  ).split('\n'))
  .filter(line => line.includes('"operation":"page.flow"'))
  .map(line => JSON.parse(line))
  .filter(line => line.titanId === titanId)
  .map(line => line.action)

test(
  'the workspace is as the owner left it after Settings closes, also when Memory opened it, and each opening and closing is logged',
  async () => {
    const titan = await othrys.titan()

    for (let index = 0; index < 12; index++) {
      await titan.owner({
        args: [
          'task',
          'create',
          '--title',
          `Kept task ${index}`,
          '--no-start',
        ],
      })
    }

    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
      viewport: {
        width: 1440,
        height: 600,
      },
    })
    const workspace = page.locator(`[data-titan-workspace="${titan.id}"]`)
    const lastCard = workspace.locator('[data-task]').last()
    await lastCard.waitFor()
    await lastCard.scrollIntoViewIfNeeded()
    const cardElement = await lastCard.elementHandle()
    const cardTop = () => cardElement!.evaluate(card =>
      Math.round(card.getBoundingClientRect().top))
    let topBefore = await cardTop()
    const button = ({ name }: { name: string }) => page.getByRole(
      'button',
      {
        name,
        exact: true,
      },
    )

    const expectWorkspaceKept = async () => {
      await lastCard.waitFor()
      expect(await cardElement!.evaluate(card => card.isConnected)).toBe(true)
      expect(await cardTop()).toBe(topBefore)
      expect(await workspace.locator('[data-task]').count()).toBe(12)
    }

    await button({ name: 'Memory' }).click()
    await button({ name: 'Close Settings' }).waitFor()
    await page.goBack()
    await expectWorkspaceKept()

    await workspace.getByRole(
      'button',
      {
        name: 'New task in Ideas',
        exact: true,
      },
    ).click()
    const title = workspace.getByRole(
      'textbox',
      { name: 'Task title' },
    )
    await title.fill('Half a task')
    await lastCard.scrollIntoViewIfNeeded()
    topBefore = await cardTop()
    await page.keyboard.press('ControlOrMeta+Comma')
    await page.getByRole(
      'heading',
      {
        name: 'Settings',
        exact: true,
      },
    ).click()
    await button({ name: 'Close Settings' }).click()
    await expectWorkspaceKept()
    expect(await title.inputValue()).toBe('Half a task')

    await until({
      what: 'every opening and closing to be logged',
      check: () => {
        const flows = pageFlows({ titanId: titan.id })

        return [
          'settings.open',
          'settings.close',
        ].every(action => flows.includes(action))
      },
    })
  },
)

test(
  'Settings opened over a floating card can be used, and closing it brings the card back with its unsent text',
  async () => {
    const titan = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--key',
        'floating-under-settings',
        '--title',
        'Floating under Settings',
        '--no-start',
      ],
    })
    const task = await titan.task({ key: 'floating-under-settings' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    await page.locator(`[data-column] [data-card="${task.id}"]`).click()
    const card = page.getByRole(
      'dialog',
      {
        name: 'Floating under Settings',
        exact: true,
      },
    )
    const message = card.getByRole(
      'textbox',
      {
        name: 'Message worker',
        exact: true,
      },
    )
    await message.fill('Not sent before Settings')
    await page.keyboard.press('ControlOrMeta+Comma')
    const sections = page.getByRole(
      'navigation',
      { name: 'Settings sections' },
    )
    await sections.waitFor()
    expect(await card.isVisible()).toBe(false)
    await page.keyboard.press('Escape')
    await sections.getByText(
      'About',
      { exact: true },
    ).click()
    await page.getByText(
      'Version and upgrade',
      { exact: true },
    ).waitFor()
    await page.keyboard.press('ControlOrMeta+Comma')
    await sections.waitFor({ state: 'detached' })
    await card.waitFor()
    expect(await message.innerText()).toBe('Not sent before Settings')
  },
)
