import { inform } from '#cli/command-notices.ts'
import { isDefaultHome, othrysHome } from '#store/paths.ts'

export function requireSetupHome({ allowCustomHome }: { allowCustomHome: boolean }) {
  if (allowCustomHome || isDefaultHome()) {
    return
  }

  inform({
    reason: `Setup changes user-wide configuration for custom home ${othrysHome()}`,
    clear: 'Use othrys setup --preview to inspect the installation or othrys setup --remove to remove it',
  })
}
