import { macBox } from '../../../scripts/trial/guarded-serve.ts'
import { serveRunnerTrial } from '../../../scripts/trial/runner-trial.ts'

const [
  copy,
  build,
] = process.argv.slice(2)
process.exitCode = await serveRunnerTrial({
  copy,
  build,
  box: ({
    copy,
    runners,
  }) => macBox({
    copy,
    runners,
  }).map(argument =>
    argument.replace(
      '(deny network-outbound)',
      '(allow network-outbound)',
    )),
})
