const HEAT_LINE = /^.+ is slowing down because of heat(?: · -?\d+ °C)?$/

export const heatLineText = ({
  name,
  celsius,
}: {
  name: string
  celsius: number | null
}) => `${name} is slowing down because of heat${celsius === null ? '' : ` · ${Math.round(celsius)} °C`}`

export const isHeatLine = ({ text }: { text: string }) => HEAT_LINE.test(text)
