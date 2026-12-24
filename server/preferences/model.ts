import type { EventBase } from '#store/events.ts'

export interface ViewPreferences {
  workspace: import('./workspace.ts').WorkspaceLayout
  focusMode: boolean
  lastMessageOnCards: boolean
  defaultTitanWidth: number
  theme: 'light' | 'dark' | 'system'
  fontSize: number
  chatFontSize: number
  codeFontSize: number
  titanWidth: number
  toolDetails: boolean
  thinkingDetails: boolean
  cardTraceOverrides: Record<string, {
    tools?: boolean
    thinking?: boolean
  }>
}

export type SavedView = Omit<ViewPreferences, 'titanWidth'> & Partial<Pick<ViewPreferences, 'titanWidth'>>

export type ViewEvent = EventBase & {
  type: 'titan.view'
  data: {
    before: SavedView
    after: SavedView
  }
}
