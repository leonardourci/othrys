import { stepsFrom, type Step } from '#drawings/steps.ts'

interface DrawingPlace {
  name: string
  title: string
  version: number
  selector: string
  inside?: string
  steps?: Step[]
  choice?: {
    key: string
    text: string
  }
}

export interface DraftComment {
  id: string
  messageId: string
  reference?: string
  block: number
  offset: number
  start?: number
  end?: {
    offset: number
    position: number
  }
  quote: string
  text: string
  paragraph?: string
  at?: string
  images?: string[]
  drawing?: DrawingPlace
}

export interface ComposerDraft {
  text: string
  comments: DraftComment[]
  edited: number
  id: string
}

export function newerDraft({
  incoming,
  current,
}: {
  incoming: ComposerDraft
  current?: ComposerDraft
}) {
  return !current || incoming.edited > current.edited
    || (incoming.edited === current.edited && incoming.id > current.id)
}

export function draftComment({ value }: { value: unknown }): DraftComment | undefined {
  if (!value || typeof value !== 'object') {
    return
  }

  const comment = value as DraftComment
  const indices = [
    comment.block,
    comment.offset,
    comment.start,
    comment.end?.position,
    comment.end?.offset,
  ]
  const strings = [
    comment.reference,
    comment.paragraph,
    comment.at,
  ]
  const validIdentity = typeof comment.id === 'string' && !!comment.id && typeof comment.messageId === 'string'
    && typeof comment.text === 'string' && typeof comment.quote === 'string'
  const validIndices = Number.isSafeInteger(comment.block) && Number.isSafeInteger(comment.offset)
    && indices.every(index => index === undefined || (Number.isSafeInteger(index) && index >= 0))
  const validStrings = strings.every(text => text === undefined || typeof text === 'string')
  const validEnd = comment.end === undefined || (!!comment.end && typeof comment.end === 'object'
    && Number.isSafeInteger(comment.end.position) && Number.isSafeInteger(comment.end.offset))
  const { drawing } = comment
  const validDrawing = drawing === undefined || (!!drawing && [
    drawing.name,
    drawing.title,
    drawing.selector,
  ].every(text => typeof text === 'string') && Number.isSafeInteger(drawing.version)
    && (drawing.inside === undefined || typeof drawing.inside === 'string')
    && (drawing.steps === undefined || !!stepsFrom({ value: drawing.steps }))
    && (drawing.choice === undefined || !!drawing.choice && [
      drawing.choice.key,
      drawing.choice.text,
    ].every(text => typeof text === 'string')))
  const validImages = comment.images === undefined
    || (Array.isArray(comment.images) && comment.images.every(path => typeof path === 'string'))

  if (validIdentity && validIndices && validStrings && validEnd && validImages && validDrawing) {
    return comment
  }
}

export function draftValue({ value }: { value: unknown }): ComposerDraft | undefined {
  if (!value || typeof value !== 'object') {
    return
  }

  const draft = value as ComposerDraft

  const valid = typeof draft.text === 'string' && Array.isArray(draft.comments)
    && draft.comments.every(value => draftComment({ value }) !== undefined)
    && Number.isSafeInteger(draft.edited) && draft.edited >= 0
    && typeof draft.id === 'string' && !!draft.id

  if (valid) {
    return draft
  }
}
