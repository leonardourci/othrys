import { z } from 'zod'

// What a text of another program holds, or nothing when it is not what we know.
export function parsed<Known>({
  text,
  schema,
}: {
  text: string
  schema: z.ZodType<Known>
}): Known | undefined {
  try {
    return schema.parse(JSON.parse(text))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      return undefined
    }

    throw error
  }
}
