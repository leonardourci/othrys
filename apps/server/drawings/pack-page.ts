import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parse, parseFragment, serialize } from 'parse5'
import { parseSrcset, stringifySrcset } from 'srcset'
import { TitanError } from '#store/errors.ts'
import { packCss } from './pack-css.ts'
import { modulePacker } from './pack-modules.ts'
import { pageElements, attribute, importMapOf, pageText, setPageText } from './page-html.ts'
import { embeddedResource, pageResource } from './resources.ts'

export async function packPageContent({ page }: { page: string }): Promise<string> {
  if (!existsSync(page)) {
    throw new TitanError({
      message: `File not found: ${page}`,
      code: 'NOT_FOUND',
      field: 'page',
    })
  }

  const root = realpathSync(dirname(page))
  const path = pageResource({
    root,
    from: join(
      root,
      basename(page),
    ),
    address: encodeURIComponent(basename(page)),
  })

  if (!path) {
    throw new TitanError({
      message: `Page is not a file inside its folder: ${page}`,
      code: 'VALIDATION_ERROR',
      field: 'page',
    })
  }

  const source = readFileSync(
    path,
    'utf8',
  )
  const document = parse(source)
  const modules = await modulePacker({ root })
  const moduleSources: {
    element: ReturnType<typeof pageElements>[number]
    key: string
  }[] = []
  const elements = pageElements({ node: document })

  for (const element of elements) {
    const style = attribute({
      element,
      name: 'style',
    })

    if (style) {
      style.value = packCss({
        css: `x{${style.value}}`,
        from: path,
        root,
      }).slice(
        2,
        -1,
      )
    }

    if (element.tagName === 'style') {
      const css = pageText({ element })
      setPageText({
        element,
        text: packCss({
          css,
          from: path,
          root,
        }).replace(
          /<\/style/gi,
          '<\\/style',
        ),
      })
    }

    const srcset = attribute({
      element,
      name: 'srcset',
    })

    if (srcset) {
      srcset.value = stringifySrcset(parseSrcset(srcset.value).map(item => ({
        ...item,
        url: embeddedResource({
          root,
          from: path,
          address: item.url,
        }),
      })))
    }

    if (element.tagName === 'link') {
      const href = attribute({
        element,
        name: 'href',
      })
      const rel = attribute({
        element,
        name: 'rel',
      })?.value.toLowerCase().split(/\s+/) ?? []
      const file = href && pageResource({
        root,
        from: path,
        address: href.value,
      })

      if (file && rel.includes('stylesheet') && !rel.includes('alternate') && !attribute({
        element,
        name: 'disabled',
      })) {
        element.tagName = element.nodeName = 'style'
        element.attrs = element.attrs.filter(item => ![
          'rel',
          'href',
          'integrity',
          'crossorigin',
        ].includes(item.name))
        setPageText({
          element,
          text: packCss({
            css: readFileSync(
              file,
              'utf8',
            ),
            from: file,
            root,
            visited: new Set([file]),
          }).replace(
            /<\/style/gi,
            '<\\/style',
          ),
        })
      } else if (href && !rel.includes('stylesheet')) {
        href.value = embeddedResource({
          root,
          from: path,
          address: href.value,
        })
      }
    }

    if (element.tagName === 'script') {
      const src = attribute({
        element,
        name: 'src',
      })
      const module = attribute({
        element,
        name: 'type',
      })?.value === 'module'

      if (src) {
        const file = pageResource({
          root,
          from: path,
          address: src.value,
        })

        if (file) {
          if (module) {
            moduleSources.push({
              element,
              key: modules.file({
                path: file,
                address: src.value,
              }),
            })
          } else {
            const text = readFileSync(
              file,
              'utf8',
            )
            src.value = `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
          }

          element.attrs = element.attrs.filter(item => ![
            'integrity',
            'crossorigin',
          ].includes(item.name))
        }
      } else if (module) {
        const text = pageText({ element })
        setPageText({
          element,
          text: modules.rewrite({
            text,
            from: path,
          }),
        })
      }

      continue
    }

    if ([
      'img',
      'source',
      'video',
      'audio',
      'track',
      'input',
      'embed',
      'image',
    ].includes(element.tagName)) {
      for (const item of element.attrs) {
        if ([
          'src',
          'poster',
          'href',
        ].includes(item.name)) {
          item.value = embeddedResource({
            root,
            from: path,
            address: item.value,
          })
        }
      }
    }
  }

  const imports = modules.finish()

  for (const {
    element,
    key,
  } of moduleSources) {
    attribute({
      element,
      name: 'src',
    })!.value = imports[key]!
  }

  if (Object.keys(imports).length) {
    const map = elements.find(element => element.tagName === 'script' && attribute({
      element,
      name: 'type',
    })?.value === 'importmap')

    if (map) {
      const text = pageText({ element: map })
      const original = importMapOf({ text })
      setPageText({
        element: map,
        text: JSON.stringify({
          ...original,
          imports: {
            ...original.imports,
            ...imports,
          },
        }).replaceAll(
          '<',
          '\\u003c',
        ),
      })
    } else {
      const head = elements.find(element => element.tagName === 'head')!
      const fragment = parseFragment(`<script type="importmap">${JSON.stringify({ imports })}</script>`)

      for (const child of fragment.childNodes) {
        child.parentNode = head
      }

      head.childNodes.unshift(...fragment.childNodes)
    }
  }

  return serialize(document)
}
