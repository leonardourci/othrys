// KEEP: older chats say it with the group of Titans the account was outside of.
const ACCOUNT_WARNING = /^Titan runs on \S+, because \S+ is (outside polis \S+|not one of .+’s accounts)$/

export const accountWarningText = ({
  running,
  asked,
  name,
}: {
  running: string
  asked: string
  name: string
}) => `Titan runs on ${running}, because ${asked} is not one of ${name}’s accounts`

export const isAccountWarning = ({ text }: { text: string }) => ACCOUNT_WARNING.test(text)
