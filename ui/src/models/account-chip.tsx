export function AccountChip({ name }: { name: string }) {
  return <b className="account-chip truncate rounded-full border border-line bg-raised px-2 py-px font-mono text-meta">{name}</b>
}
