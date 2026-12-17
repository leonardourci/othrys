const USE_WARNING = /^Titan runs on .+, which is outside titans\.[^\s.]+\.dispatch\.use$/

export const useWarningText = ({
  titanId,
  running,
}: {
  titanId: string
  running: string
}) => `Titan runs on ${running}, which is outside titans.${titanId}.dispatch.use`

export const isUseWarning = ({ text }: { text: string }) => USE_WARNING.test(text)
