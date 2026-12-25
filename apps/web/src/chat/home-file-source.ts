export function homeFileSource({
  route,
  titanId,
}: {
  route: string
  titanId?: string
}): string {
  const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content ?? ''
  const file = route.split('/').map(encodeURIComponent)
    .join('/')
  // KEEP: cached chat can render while navigation still has the previous Titan's base URL.
  const base = titanId ? `/titan/${encodeURIComponent(titanId)}/` : ''

  return `${base}${file}?token=${encodeURIComponent(token)}`
}
