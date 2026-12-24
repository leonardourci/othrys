export const projectFolderName = ({ name }: { name: string }) => name.toLowerCase().replace(
  /[^a-z0-9]+/g,
  '-',
)
  .replace(
    /^-+|-+$/g,
    '',
  ) || 'project'
