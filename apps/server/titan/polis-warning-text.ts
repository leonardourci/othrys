const POLIS_WARNING = /^Titan runs on \S+, because \S+ is outside polis \S+$/

export const polisWarningText = ({
  running,
  asked,
  polis,
}: {
  running: string
  asked: string
  polis: string
}) => `Titan runs on ${running}, because ${asked} is outside polis ${polis}`

export const isPolisWarning = ({ text }: { text: string }) => POLIS_WARNING.test(text)
