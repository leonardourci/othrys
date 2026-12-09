import { useState, type ComponentProps, type SubmitEvent } from 'react'

export function Form({
  children,
  submit,
  onInput,
  ...props
}: Omit<ComponentProps<'form'>, 'onSubmit'> & { submit?({ event }: { event: SubmitEvent<HTMLFormElement> }): void }) {
  const [
    error,
    setError,
  ] = useState('')

  return (
    <form
      {...props}
      noValidate
      onInput={event => {
        setError('')
        onInput?.(event)
      }}
      onSubmit={event => {
        const field = [...event.currentTarget.elements].find(element =>
          (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
          && element.willValidate && !element.validity.valid)

        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          event.preventDefault()
          const label = field.getAttribute('aria-label') ?? field.labels?.[0]?.textContent?.trim() ?? 'This field'
          const message = field.validity.valueMissing ? `${label} is required.` : `Enter a valid ${label.toLowerCase()}.`
          setError(message)
          field.focus()

          return
        }

        setError('')
        submit?.({ event })
      }}
    >
      {children}
      {error && <p role="alert" className="text-ui text-red">{error}</p>}
    </form>
  )
}
