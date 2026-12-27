import type { UpgradeStatus } from '#upgrade/model.ts'
import { clock } from '#web-shared/time.ts'
import { platform } from '#web-shared/platform.ts'
import { versionName } from '#cli/version-name.ts'
import { Button } from '#web-shared/ui/controls.tsx'
import { Disclosure } from '#web-shared/ui/disclosure.tsx'
import { IdentityCredits } from '#web-shared/ui/icons/identity-credits.tsx'

const checkedDay = ({ at }: { at: string }) => {
  const day = new Date(at).toDateString()

  return day === new Date().toDateString() ? 'today'
    : day === new Date(Date.now() - 86_400_000).toDateString() ? 'yesterday'
      : `on ${new Date(at).toLocaleDateString()}`
}

export function upgradeStatus({ upgrade }: { upgrade?: UpgradeStatus }): string {
  if (!upgrade) {
    return 'Not checked for upgrades yet.'
  }

  const checked = `checked ${checkedDay({ at: upgrade.checkedAt })} at ${clock({ at: upgrade.checkedAt })}`

  return upgrade.available ? `A newer Othrys is available, ${checked}.` : `Up to date, ${checked}.`
}

function versionText({ version }: { version?: string }) {
  if (!version) {
    return <>Version <code>unknown</code>.</>
  }

  const label = version.split('+')[0] ?? version
  const name = versionName({ label })

  if (name === label) {
    return <>Version <code>{version}</code>.</>
  }

  return <>Version {name} (<code>{version}</code>).</>
}

function Version({
  upgrade,
  startUpgrade,
}: {
  upgrade?: UpgradeStatus
  startUpgrade(): void
}) {
  const version = document.querySelector<HTMLMetaElement>('meta[name=othrys-version]')?.content

  return (
    <div className="about-version flex flex-wrap items-center gap-3">
      <p>{versionText({ version })} {upgradeStatus({ upgrade })}</p>
      {upgrade?.available && <Button variant="primary" onClick={startUpgrade}>Upgrade</Button>}
    </div>
  )
}

export function About({
  upgrade,
  startUpgrade,
}: {
  upgrade?: UpgradeStatus
  startUpgrade(): void
}) {
  return (
    <section className="about flex flex-col gap-2 text-ui [&_a]:underline [&_summary]:cursor-pointer" aria-label="About Othrys">
      <p>Othrys brings your agents and their work into a Titan.</p>
      <Version upgrade={upgrade} startUpgrade={startUpgrade} />
      {platform() === 'desktop' && (
        <p>
          On Debian packages, to update an app-installed service, run othrys setup --remove,
          quit the app, install the new .deb, then reopen Othrys. The next launch recreates
          the service with the installed version and keeps your Othrys home.
          The package installer manages app updates.
        </p>
      )}
      <Disclosure title="License notices">
        <IdentityCredits />
        <p>GFS Neohellenic by the Greek Font Society is distributed under the <a href="/fonts/gfs-neohellenic/OFL.txt" target="_blank" rel="noreferrer">SIL Open Font License 1.1</a>.</p>
        <p>Inter by Rasmus Andersson is distributed under the <a href="/fonts/inter/OFL.txt" target="_blank" rel="noreferrer">SIL Open Font License 1.1</a>.</p>
        <p>JetBrains Mono is distributed under the <a href="/fonts/jetbrains-mono/OFL.txt" target="_blank" rel="noreferrer">SIL Open Font License 1.1</a>.</p>
        <p>Tabler interface icons are distributed under the <a href="/licenses/tabler-icons.txt" target="_blank" rel="noreferrer">MIT License</a>.</p>
        <p>Claude Code and Codex marks identify Anthropic and OpenAI. The marks are from Simple Icons, distributed under <a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noreferrer">CC0 1.0</a>. Trademarks belong to their respective owners.</p>
      </Disclosure>
    </section>
  )
}
