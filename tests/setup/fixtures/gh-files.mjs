// The fake GitHub's branches and files: $OTHRYS_FAKE_GITHUB/<owner>/<repo>/files.json maps each branch to its files and their text.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { writeRecord } from './write-record.ts'

const blob = ({ text }) => createHash('sha1').update(text)
  .digest('hex')

const failure = ({
  status,
  message,
}) => `error: HTTP ${status}: ${message}`

const changedLines = ({
  before,
  after,
}) => {
  const old = before.split('\n')
  const next = after.split('\n')

  return [
    ...old.filter(line => !next.includes(line)).map(line => `-${line}`),
    ...next.filter(line => !old.includes(line)).map(line => `+${line}`),
  ].join('\n')
}

const openPullRequests = ({
  folder,
  repo,
}) => readdirSync(folder)
  .filter(file => /^\d+\.json$/.test(file))
  .map(file => ({
    number: Number.parseInt(
      file,
      10,
    ),
    ...JSON.parse(readFileSync(
      join(
        folder,
        file,
      ),
      'utf8',
    )),
  }))
  .filter(({ state }) => state === 'open')
  .map(pull => ({
    number: pull.number,
    html_url: `https://github.com/${repo}/pull/${pull.number}`,
    title: pull.title,
    head: {
      ref: pull.branch,
      repo: { full_name: pull.fork ?? repo },
    },
  }))

export function fileAnswer({
  root,
  method,
  route,
}) {
  const [
    address,
    search,
  ] = route.split('?')
  const match = /^\/repos\/([^/]+\/[^/]+)\/(git\/refs?|contents|pulls|compare)(?:\/(.+))?$/.exec(address)
  const [
    , repo,
    what,
    rest,
  ] = match ?? []
  const folder = join(
    root,
    repo ?? '',
  )
  const store = join(
    folder,
    'files.json',
  )

  if (!match || !existsSync(store) || (what === 'pulls' && rest)) {
    return undefined
  }

  const query = new URLSearchParams(search)
  const branches = JSON.parse(readFileSync(
    store,
    'utf8',
  ))
  const sent = method === 'GET' ? {} : JSON.parse(readFileSync(
    0,
    'utf8',
  ))
  const save = () => writeRecord({
    file: store,
    content: JSON.stringify(branches),
  })

  if (what === 'git/ref') {
    return {
      value: {
        object: {
          sha: blob({
            text: JSON.stringify(branches[rest.replace(
              'heads/',
              '',
            )]),
          }),
        },
      },
    }
  }

  if (what === 'git/refs') {
    const branch = sent.ref.replace(
      'refs/heads/',
      '',
    )

    if (branches[branch]) {
      return {
        error: failure({
          status: 422,
          message: 'Reference already exists',
        }),
      }
    }

    branches[branch] = { ...branches.main }
    save()

    return { value: { ref: sent.ref } }
  }

  if (what === 'compare') {
    const [
      base,
      head,
    ] = rest.split('...').map(name => branches[decodeURIComponent(name)])
    const files = Object.keys(head).filter(file => head[file] !== base[file])

    return {
      value: {
        files: files.map(filename => ({
          filename,
          patch: changedLines({
            before: base[filename],
            after: head[filename],
          }),
        })),
      },
    }
  }

  if (what === 'contents') {
    const files = branches[sent.branch ?? query.get('ref')]

    if (method === 'GET') {
      return files?.[rest] === undefined ? {
        error: failure({
          status: 404,
          message: 'Not Found',
        }),
      } : {
        value: {
          sha: blob({ text: files[rest] }),
          content: Buffer.from(files[rest]).toString('base64'),
        },
      }
    }

    if (sent.sha !== blob({ text: files[rest] })) {
      return {
        error: failure({
          status: 409,
          message: `${rest} does not match ${sent.sha}`,
        }),
      }
    }

    files[rest] = Buffer.from(
      sent.content,
      'base64',
    ).toString('utf8')
    save()

    return { value: { content: { path: rest } } }
  }

  const open = openPullRequests({
    folder,
    repo,
  })

  if (method === 'GET') {
    const head = query.get('head')?.split(':')[1]

    return { value: head ? open.filter(pull => pull.head.ref === head) : open }
  }

  const same = JSON.stringify(branches[sent.head]) === JSON.stringify(branches[sent.base])

  if (same || open.some(pull => pull.head.ref === sent.head)) {
    return {
      error: failure({
        status: 422,
        message: 'Validation Failed',
      }),
    }
  }

  const taken = readdirSync(folder).map(file => Number.parseInt(
    file,
    10,
  ))
    .filter(Number.isInteger)
  const number = 1 + Math.max(
    900,
    ...taken,
  )
  writeRecord({
    file: join(
      folder,
      `${number}.json`,
    ),
    content: JSON.stringify({
      state: 'open',
      title: sent.title,
      body: sent.body,
      branch: sent.head,
      base: sent.base,
    }),
  })

  return {
    value: {
      number,
      html_url: `https://github.com/${repo}/pull/${number}`,
      head: { ref: sent.head },
    },
  }
}
