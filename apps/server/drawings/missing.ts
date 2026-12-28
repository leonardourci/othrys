import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parse } from 'parse5'
import { parseSrcset } from 'srcset'
import { init, parse as moduleReferences } from 'es-module-lexer/minimal'
import { pageElements, attribute, importMapOf, pageText } from './page-html.ts'
import { pageResource } from './resources.ts'

const INSIDE_THE_PAGE = /^(?:data:|blob:|about:|#)/i
const CSS_ADDRESS = /(?:url\(\s*|@import\s+)["']?([^"')\s;]+)/gi
const NAMED_FILE = /["'`]([^"'`\s]+\.(?:png|jpe?g|gif|webp|avif|svg|woff2?|mp4|webm|mp3|json))["'`]/gi
const SCRIPT_DATA = /^data:(?:text|application)\/javascript;base64,([^#]*)/s

export async function missingFrom({
  html,
  page,
}: {
  html: string
  page: string
}): Promise<string[]> {
  await init()
  const missing = new Set<string>()
  const root = realpathSync(dirname(page))

  const add = ({ address }: { address: string }) => {
    if (address && !INSIDE_THE_PAGE.test(address)) {
      missing.add(address)
    }
  }

  const css = ({ text }: { text: string }) => {
    for (const [
      , address,
    ] of text.matchAll(CSS_ADDRESS)) {
      add({ address: address! })
    }
  }

  const script = ({
    text,
    module = false,
  }: {
    text: string
    module?: boolean
  }) => {
    for (const [
      , file,
    ] of text.matchAll(NAMED_FILE)) {
      if (pageResource({
        root,
        from: join(
          root,
          basename(page),
        ),
        address: file!,
      })) {
        add({ address: file! })
      }
    }

    if (module) {
      const [references] = moduleReferences(text)

      for (const reference of references) {
        if (reference.n && !reference.n.startsWith('othrys-packed:')) {
          add({ address: reference.n })
        }
      }
    }
  }

  for (const element of pageElements({ node: parse(html) })) {
    if (element.tagName === 'script') {
      const src = attribute({
        element,
        name: 'src',
      })?.value

      if (attribute({
        element,
        name: 'type',
      })?.value === 'importmap') {
        const map = importMapOf({ text: pageText({ element }) })
        const imports = typeof map.imports === 'object' && map.imports !== null ? map.imports : {}

        for (const address of Object.values(imports)) {
          if (typeof address !== 'string') {
            continue
          }

          const encoded = address.match(SCRIPT_DATA)?.[1]

          if (encoded) {
            script({
              text: Buffer.from(
                encoded,
                'base64',
              ).toString('utf8'),
              module: true,
            })
          } else {
            add({ address })
          }
        }

        continue
      }

      const text = src?.match(SCRIPT_DATA)?.[1]

      if (src) {
        add({ address: src })
      }

      script({
        text: text ? Buffer.from(
          text,
          'base64',
        ).toString('utf8') : pageText({ element }),
        module: attribute({
          element,
          name: 'type',
        })?.value === 'module',
      })
      continue
    }

    if (element.tagName === 'style') {
      css({ text: pageText({ element }) })
    }

    const style = attribute({
      element,
      name: 'style',
    })

    if (style) {
      css({ text: style.value })
    }

    const srcset = attribute({
      element,
      name: 'srcset',
    })

    if (srcset) {
      for (const item of parseSrcset(srcset.value)) {
        add({ address: item.url })
      }
    }

    if ([
      'img',
      'source',
      'video',
      'audio',
      'track',
      'iframe',
      'embed',
      'link',
      'image',
      'input',
    ].includes(element.tagName)) {
      for (const item of element.attrs) {
        if ([
          'src',
          'href',
          'poster',
        ].includes(item.name)) {
          add({ address: item.value })
        }
      }
    }
  }

  return [...missing]
}
