import type { Page } from 'playwright-core'

export async function openTitanAgentSetting({
  page,
  name,
}: {
  page: Page
  name: 'Model' | 'Effort'
}) {
  const trigger = page.locator('[data-titan-workspace][data-active=true] .titan-chat .composer').getByRole(
    'button',
    { name: /^Titan agent settings:/ },
  )

  if (await trigger.getAttribute('aria-expanded') !== 'true') {
    await trigger.click()
  }

  await page.getByRole(
    'listbox',
    {
      name: 'Settings',
      exact: true,
    },
  )
    .getByRole(
      'button',
      { name: new RegExp(`^${name}`) },
    )
    .click()
}
