import { othrysHome } from '#store/paths.ts'
import { applyResearchMove, planResearchMove } from '#documents/research-move.ts'

const home = othrysHome()
const moves = planResearchMove({ home })
const moveCount = moves.filter(move => !move.skip).length

for (const move of moves) {
  console.log(move.skip
    ? `skip  ${move.name}: ${move.skip}`
    : `move  ${move.name} -> documents/${move.name}  task=${move.owner?.task || 'none found'} titan=${move.owner?.titan || '-'} header=${move.header ? 'added' : 'kept'}`)
}

if (process.argv[2] === '--apply') {
  applyResearchMove({
    home,
    moves,
  })
  console.log(`moved ${moveCount} items; symlinks left in research/`)
} else {
  console.log(`dry run: ${moveCount} to move, nothing changed. Pass --apply to move them.`)
}
