import { z } from 'zod'
import { TitanError } from '#store/errors.ts'

const LONGEST_TEXT = 10_000
const LONGEST_KEY = 12
const NOTCHES = 3

// A place in the picture, as a share of its width and height, so the page may show it at any size.
const PLACE = {
  x: z.number().min(0)
    .max(1),
  y: z.number().min(0)
    .max(1),
}
const INPUT = z.union([
  z.strictObject({
    press: z.strictObject({
      ...PLACE,
      count: z.union([
        z.literal(1),
        z.literal(2),
      ]).default(1),
    }),
  }),
  z.strictObject({
    scroll: z.strictObject({
      ...PLACE,
      direction: z.enum([
        'up',
        'down',
        'left',
        'right',
      ]),
    }),
  }),
  z.strictObject({
    text: z.string().min(1)
      .max(LONGEST_TEXT),
  }),
  z.strictObject({
    key: z.string().min(1)
      .max(LONGEST_KEY),
    modifiers: z.array(z.enum([
      'cmd',
      'ctrl',
      'option',
      'shift',
    ])).default([]),
  }),
])

export type OwnerInput = z.infer<typeof INPUT>

export function readOwnerInput({ value }: { value: unknown }): OwnerInput {
  const read = INPUT.safeParse(value)

  if (!read.success) {
    throw new TitanError({
      code: 'VALIDATION_ERROR',
      message: 'Not a press, a scroll, a text or a key',
    })
  }

  return read.data
}

// The driver's own call for what the owner did in the picture, which was `width` by `height` when they saw it.
export function callFor({
  input,
  width,
  height,
}: {
  input: OwnerInput
  width: number
  height: number
}): {
  name: string
  args: Record<string, unknown>
} {
  const pixels = ({
    x,
    y,
  }: {
    x: number
    y: number
  }) => ({
    x: Math.min(
      Math.floor(x * width),
      width - 1,
    ),
    y: Math.min(
      Math.floor(y * height),
      height - 1,
    ),
  })

  if ('press' in input) {
    return {
      name: 'click',
      args: {
        ...pixels(input.press),
        count: input.press.count,
      },
    }
  }

  if ('scroll' in input) {
    return {
      name: 'scroll',
      args: {
        ...pixels(input.scroll),
        direction: input.scroll.direction,
        amount: NOTCHES,
      },
    }
  }

  return 'text' in input ? {
    name: 'type_text',
    args: { text: input.text },
  } : {
    name: 'press_key',
    args: {
      key: input.key,
      modifiers: input.modifiers,
    },
  }
}
