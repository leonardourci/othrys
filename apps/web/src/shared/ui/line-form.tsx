import type { ComponentProps } from 'react'
import { Input } from './controls.tsx'
import { Form } from './form.tsx'

export function LineForm({
  label,
  value,
  change,
  submit,
  error,
  className,
  ...input
}: {
  label: string
  value: string
  change({ value }: { value: string }): void
  submit(): void
  error?: string
} & Pick<ComponentProps<typeof Input>, 'placeholder' | 'className' | 'autoCapitalize' | 'autoCorrect'>) {
  return (
    <Form className={className} error={error} submit={submit}>
      <Input
        {...input}
        className="w-full"
        aria-label={label}
        value={value}
        required
        onChange={event => change({ value: event.target.value })}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
      />
    </Form>
  )
}
