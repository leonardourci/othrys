import { useCallback } from 'react'
import { modelName, type ModelNames } from '#agents/model-name.ts'
import { receiveValue, useReceivedValue } from '#web-shared/cached-list.ts'

const MODEL_NAMES = 'model-names'

export type NameModel = ({ model }: { model?: string }) => string

export const receiveModelNames = ({ names }: { names: ModelNames }) => receiveValue({
  key: MODEL_NAMES,
  value: names,
})

export const useModelNames = () => useReceivedValue<ModelNames>({ key: MODEL_NAMES })

export function useModelName(): NameModel {
  const names = useModelNames()

  return useCallback(
    ({ model }) => modelName({
      model,
      names,
    }),
    [names],
  )
}
