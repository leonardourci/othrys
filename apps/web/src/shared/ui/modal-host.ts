// Only what is inside an open modal dialog can be seen above it and pressed.
export const modalHost = ({ from }: { from: Element | null | undefined }) =>
  from?.closest('dialog:modal') ?? document.body
