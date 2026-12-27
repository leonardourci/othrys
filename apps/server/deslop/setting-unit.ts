export const settingUnit = ({ name }: { name: string }) => name.endsWith('Minutes') ? 'minutes' : undefined
