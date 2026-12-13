import { useState, type ComponentProps } from 'react'

type ValidatedField = HTMLInputElement | HTMLTextAreaElement

export function Form({
  children,
  submit,
  onInput,
  error = '',
  ...props
}: Omit<ComponentProps<'form'>, 'onSubmit'> & {
  submit(): void
  error?: string
}) {
  const [
    validation,
    setValidation,
  ] = useState('')
  const message = validation || error

  return (
    <form
      {...props}
      noValidate
      onInput={event => {
        setValidation('')
        onInput?.(event)
      }}
      onSubmit={event => {
        event.preventDefault()
        const elements = [...event.currentTarget.elements]
        const field = elements.find((element): element is ValidatedField =>
          (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)
          && element.willValidate && !element.validity.valid)

        if (field) {
          const label = field.getAttribute('aria-label') ?? field.labels?.[0]?.textContent?.trim() ?? 'This field'
          const invalid = field.validity.valueMissing ? `${label} is required.` : `Enter a valid ${label.toLowerCase()}.`
          setValidation(invalid)
          field.focus()

          return
        }

        setValidation('')
        submit()
      }}
    >
      {children}
      {message && <p role="alert" className="text-ui text-red">{message}</p>}
    </form>
  )
}
