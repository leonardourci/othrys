import type { OwnerInput } from '#computer/owner-input.ts'
import { homeFileSource } from '#web-chat/home-file-source.ts'

export const iconSource = ({
  titanId,
  icon,
}: {
  titanId: string
  icon: string
}) => homeFileSource({
  route: `computer/icons/${icon}`,
  titanId,
})

export const pictureSource = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}) => homeFileSource({
  route: `computer/tasks/${task}/picture`,
  titanId,
})

// Says why the window did not take it, or nothing when it did.
export async function sendInput({
  titanId,
  task,
  input,
}: {
  titanId: string
  task: string
  input: OwnerInput
}): Promise<string | undefined> {
  const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content ?? ''
  const response = await fetch(
    `/titan/${encodeURIComponent(titanId)}/computer/tasks/${encodeURIComponent(task)}/input`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
    },
  )
  const {
    refused,
    error,
  } = await response.json() as {
    refused?: string
    error?: string
  }

  return error ?? refused
}
