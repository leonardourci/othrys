export const COMPACT_COMMAND = '/compact'

export const compactCommand = ({ text }: { text: string }) => /^\/compact(?:\s|$)/.test(text.trim())
