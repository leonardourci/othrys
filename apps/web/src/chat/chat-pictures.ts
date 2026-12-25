import { homeRoute, type ChatPlace } from './home-route.ts'
import { imageType, shownImagePath, WRITTEN_IMAGE } from '#titan/images.ts'

export interface Picture {
  source: string
  label: string
  route: string
}

export const pictureRoute = ({
  path,
  place,
}: {
  path: string
  place?: ChatPlace
}): string | undefined => imageType({ path }) && homeRoute({
  path,
  place,
})

const fileName = ({ path }: { path: string }) => path.slice(path.lastIndexOf('/') + 1)

export function pictureAt({
  path,
  words,
  source,
  place,
}: {
  path: string
  words?: string
  source: string
  place?: ChatPlace
}): Picture | undefined {
  const route = place && pictureRoute({
    path,
    place,
  })

  return route ? {
    source,
    route,
    label: words || fileName({ path }),
  } : undefined
}

export function pictureInCode({
  code,
  place,
}: {
  code: string
  place?: ChatPlace
}): Picture | undefined {
  const path = code.trim()

  return pictureAt({
    path,
    source: code,
    place,
  })
}

// Each written picture with its place in the text; a path that is no picture of this chat stays out.
export const picturesInText = ({
  text,
  place,
}: {
  text: string
  place?: ChatPlace
}) => [...text.matchAll(WRITTEN_IMAGE)].flatMap(match => {
  const { path } = shownImagePath({ match })
  const picture = pictureAt({
    path,
    source: match[0],
    place,
  })

  return picture ? [
    {
      picture,
      from: match.index,
      to: match.index + match[0].length,
    },
  ] : []
})
