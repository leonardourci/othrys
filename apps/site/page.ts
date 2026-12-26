import type { Words } from './words/en.ts'

export const REPOSITORY = 'https://github.com/leonardourci/othrys'
const DOCS = `${REPOSITORY}/blob/main`
const THEMES = [
  'light',
  'dark',
] as const
export const INSTALL = `git clone --single-branch ${REPOSITORY}.git
cd othrys
pnpm install
pnpm run build
pnpm add -g "$PWD"
othrys serve`

const PEAKS = 'M245.795 19.12l-52.363 153.513 26.67 61.937 38.884-52.37 53.217 67.493 11.682-40.486-78.09-190.086zM101.172 193.69l-29.06 80.222 24.54-12.715 24.803 14.33 11.64-48.013-31.923-33.825zm83.267 5.308l-20.776 60.904-15.27-16.177-14.662 60.48-37.568-21.707-33.44 17.324L19.04 420.42l84.884 30.937 73.418-22.437 73.935 19.47 71.66-21.536 91.973 25.226 77.28-31.66-48.44-89.006-39.045 26.664-38.892-27.576-27.153 42.79-15.78-10.013 39.032-61.51-26.6-64.752-15.246 52.83-60.634-76.9-43.664 58.81-31.33-72.76zm223.06 65.81L375.84 314.7l29.066 20.61 29.865-20.394-27.27-50.11z'
const GITHUB = 'M5.315 2.1c.791 -.113 1.9 .145 3.333 .966l.272 .161l.16 .1l.397 -.083a13.3 13.3 0 0 1 4.59 -.08l.456 .08l.396 .083l.161 -.1c1.385 -.84 2.487 -1.17 3.322 -1.148l.164 .008l.147 .017l.076 .014l.05 .011l.144 .047a1 1 0 0 1 .53 .514a5.2 5.2 0 0 1 .397 2.91l-.047 .267l-.046 .196l.123 .163c.574 .795 .93 1.728 1.03 2.707l.023 .295l.007 .272c0 3.855 -1.659 5.883 -4.644 6.68l-.245 .061l-.132 .029l.014 .161l.008 .157l.004 .365l-.002 .213l-.003 3.834a1 1 0 0 1 -.883 .993l-.117 .007h-6a1 1 0 0 1 -.993 -.883l-.007 -.117v-.734c-1.818 .26 -3.03 -.424 -4.11 -1.878l-.535 -.766c-.28 -.396 -.455 -.579 -.589 -.644l-.048 -.019a1 1 0 0 1 .564 -1.918c.642 .188 1.074 .568 1.57 1.239l.538 .769c.76 1.079 1.36 1.459 2.609 1.191l.001 -.678l-.018 -.168a5.03 5.03 0 0 1 -.021 -.824l.017 -.185l.019 -.12l-.108 -.024c-2.976 -.71 -4.703 -2.573 -4.875 -6.139l-.01 -.31l-.004 -.292a5.6 5.6 0 0 1 .908 -3.051l.152 -.222l.122 -.163l-.045 -.196a5.2 5.2 0 0 1 .145 -2.642l.1 -.282l.106 -.253a1 1 0 0 1 .529 -.514l.144 -.047l.154 -.03z'

export interface Asset {
  url: string
  width: number
  height: number
  // A tiny copy in base64, for pictures only.
  preview?: string
}

interface PageParts {
  words: Words
  asset({ name }: { name: string }): Asset
  address: string
  style: string
  script: string
  data: string
}

const escape = ({ text }: { text: string }) => text
  .replaceAll(
    '&',
    '&amp;',
  )
  .replaceAll(
    '<',
    '&lt;',
  )
  .replaceAll(
    '"',
    '&quot;',
  )

const mark = `<svg viewBox="0 0 512 512" aria-hidden="true"><path d="${PEAKS}"/></svg>`
const github = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${GITHUB}"/></svg>`

// A mountain range in three flat tones: cheap to draw, and the only drawing on the page.
const ridge = `<svg class="ridge" viewBox="0 0 1440 360" preserveAspectRatio="none" aria-hidden="true">
<path class="far" d="M0 262 96 176l58 48L268 96l74 92 82-70 110 124 96-90 118 96 130-118 70 60 96-134 84 96 62-44 152 130 104-70v196H0z"/>
<path d="M0 320 120 250l96 44L372 150l92 104 74-52 132 108L838 118l66 62 52-38 104 118L1168 44l86 106 48-40L1440 236v124H0z"/>
<path class="shade" d="M1168 44l86 106 26 58-34-8-14 44-30-52-26 30 6-70-18-34zM838 118l66 62 20 52-32-14-10 34-22-54-20 22 4-52zM372 150l92 104-34-6-12 26-20-44-18 16 4-44zM120 250l96 44-40 0-10 14-20-22zM1302 110l138 126-52-22-18 26-26-50-22 14-6-44z"/>
</svg>`

export function renderPage({
  words,
  asset,
  address,
  style,
  script,
  data,
}: PageParts): string {
  const {
    nav,
    hero,
    how,
    comparison,
    subscriptions,
    phone,
    point,
    memory,
    machines,
    yours,
    everything,
    install,
    questions,
    end,
  } = words

  // Phones get the app's own phone screen; a shrunken computer would be unreadable there.
  const picture = ({
    name,
    alt,
    screens = [
      'computer',
      'phone',
    ],
    eager = false,
  }: {
    name: string
    alt: string
    screens?: ('computer' | 'phone')[]
    eager?: boolean
  }) => {
    const files = screens.map(screen => ({
      screen,
      light: asset({ name: `${name}-${screen}-light.webp` }),
      dark: asset({ name: `${name}-${screen}-dark.webp` }),
    }))
    const source = ({
      file,
      media,
    }: {
      file: Asset
      media: string
    }) =>
      `<source media="${media}" srcset="${file.url}" width="${file.width}" height="${file.height}">`
    const small = files.find(({ screen }) => screen === 'phone' && screens.length > 1)
    const main = files[0]!

    const previews = files.flatMap(file => THEMES.map(theme => `--${file.screen}-${theme}:url(data:image/webp;base64,${file[theme].preview!})`))
    const place = small ? 'both' : `${main.screen}-only`

    return `<picture class="${place}" style="${previews.join(';')}">${[
      ...small ? [
        source({
          file: small.dark,
          media: '(max-width: 759px) and (prefers-color-scheme: dark)',
        }),
        source({
          file: small.light,
          media: '(max-width: 759px)',
        }),
      ] : [],
      source({
        file: main.dark,
        media: '(prefers-color-scheme: dark)',
      }),
    ].join('')}<img src="${main.light.url}" width="${main.light.width}" height="${main.light.height}" alt="${escape({ text: alt })}" ${eager ? 'fetchpriority="high"' : 'loading="lazy" decoding="async"'}></picture>`
  }

  const facts = ({ list }: { list: string[][] }) => `<ul class="facts">${list
    .map(([
      title,
      text,
    ]) => `<li><h3>${title}</h3><p>${text}</p></li>`).join('')}</ul>`

  const starButton = `<a class="star" href="${REPOSITORY}">${github}<span class="sr" data-stars-label="${nav.starCounted}">${nav.starLabel}</span><span aria-hidden="true">${nav.star}</span><span class="count" data-stars aria-hidden="true">☆</span></a>`

  const filmFiles = ([
    'computer',
    'phone',
  ] as const).flatMap(screen => THEMES.map(theme =>
    `data-${screen}-${theme}="${asset({ name: `film-${screen}-${theme}.mp4` }).url}"`)).join(' ')
  const share = asset({ name: `share-${words.language}.png` })
  const translations = [
    [
      'en',
      '/',
    ],
    [
      'pt-BR',
      '/pt/',
    ],
    [
      'x-default',
      '/',
    ],
  ].map(([
    language,
    path,
  ]) => `<link rel="alternate" hreflang="${language}" href="${address}${path}">`).join('\n')

  return `<!doctype html>
<html lang="${words.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${words.title}</title>
<meta name="description" content="${escape({ text: words.description })}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e0f11" media="(prefers-color-scheme: dark)">
<link rel="canonical" href="${address}${words.path}">
${translations}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="${asset({ name: 'othrys-display.woff2' }).url}" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${asset({ name: 'atkinson-hyperlegible-next.woff2' }).url}" as="font" type="font/woff2" crossorigin>
<meta property="og:type" content="website">
<meta property="og:site_name" content="Othrys">
<meta property="og:title" content="${words.title}">
<meta property="og:description" content="${escape({ text: words.description })}">
<meta property="og:url" content="${address}${words.path}">
<meta property="og:locale" content="${words.language === 'en' ? 'en_US' : 'pt_BR'}">
<meta property="og:image" content="${address}${share.url}">
<meta property="og:image:width" content="${share.width}">
<meta property="og:image:height" content="${share.height}">
<meta property="og:image:alt" content="${escape({ text: words.shareAlt })}">
<meta name="twitter:card" content="summary_large_image">
<style>${style}</style>
<script type="application/ld+json">${data}</script>
</head>
<body>
<a class="skip" href="#content">${words.skip}</a>
<header class="top wide">
<a class="brand" href="${words.path}" aria-label="Othrys">${mark}<span>othrys</span></a>
<nav aria-label="${nav.label}">
<a href="#how">${nav.how}</a>
<a href="#features">${nav.features}</a>
<a href="#install">${nav.install}</a>
</nav>
<a class="language" href="${words.path === '/' ? '/pt/' : '/'}" hreflang="${words.path === '/' ? 'pt-BR' : 'en'}" lang="${words.path === '/' ? 'pt-BR' : 'en'}" aria-label="${nav.otherLabel}">${nav.other}</a>
${starButton}
</header>
<main id="content">

<section class="hero">
<div class="wide opening">
<h1>${hero.title.join('<br>')}</h1>
<div>
<p class="lead">${hero.lead}</p>
<p class="actions"><a class="button" href="#install">${hero.start}</a><a class="button plain" href="${REPOSITORY}">${hero.code}</a></p>
<p class="small">${hero.facts}</p>
</div>
</div>
<div class="mountain">
${ridge}
<div class="wide">
<div class="stage" data-stage ${filmFiles}>
<div class="screen main">${picture({
  name: 'film',
  alt: hero.film,
  eager: true,
})}<video muted playsinline preload="none" aria-hidden="true" tabindex="-1" data-film="main"></video></div>
<div class="screen beside">${picture({
  name: 'film',
  alt: '',
  screens: ['phone'],
})}<video muted playsinline preload="none" aria-hidden="true" tabindex="-1" data-film="phone"></video></div>
</div>
<p class="film-control"><button type="button" class="quiet" data-film-button data-pause="${hero.pause}" data-play="${hero.play}" hidden>${hero.pause}</button></p>
</div>
</div>
</section>

<section class="how" id="how">
<div class="wide">
<div class="how-words">
<h2>${how.title}</h2>
<p class="lead">${how.lead}</p>
<ol>${how.steps.map(([
  title,
  text,
]) => `<li><h3>${title}</h3><p>${text}</p></li>`).join('')}</ol>
</div>
<div class="screen">${picture({
  name: 'task',
  alt: how.picture,
})}</div>
</div>
</section>

<section class="comparison wide">
<h2>${comparison.title}</h2>
<table>
<thead><tr><th scope="col">${comparison.before}</th><th scope="col">${comparison.after}</th></tr></thead>
<tbody>${comparison.rows.map(([
  before,
  after,
]) => `<tr><td>${before}</td><td>${after}</td></tr>`).join('')}</tbody>
</table>
</section>

<section class="subscriptions wide" id="features">
<h2>${subscriptions.title}</h2>
<p class="lead">${subscriptions.lead}</p>
<div class="screen">${picture({
  name: 'usage',
  alt: subscriptions.picture,
})}</div>
${facts({ list: subscriptions.facts })}
</section>

<section class="phone">
<div class="wide">
<div class="phones">
<div class="screen">${picture({
  name: 'voice',
  alt: phone.voice,
  screens: ['phone'],
})}</div>
<div class="screen">${picture({
  name: 'board',
  alt: phone.board,
  screens: ['phone'],
})}</div>
</div>
<div>
<h2>${phone.title}</h2>
<p class="lead">${phone.lead}</p>
${facts({ list: phone.facts })}
</div>
</div>
</section>

<section class="point wide">
<h2>${point.title}</h2>
<div class="pair">
<div><div class="screen">${picture({
  name: 'comment',
  alt: point.commentPicture,
})}</div><h3>${point.comment[0]}</h3><p>${point.comment[1]}</p></div>
<div><div class="screen">${picture({
  name: 'drawing',
  alt: point.drawingPicture,
})}</div><h3>${point.drawing[0]}</h3><p>${point.drawing[1]}</p></div>
</div>
</section>

<section class="memory wide">
<div>
<h2>${memory.title}</h2>
<p class="lead">${memory.lead}</p>
<p>${memory.more}</p>
</div>
<figure class="file"><figcaption>${memory.file}</figcaption><pre tabindex="0">${escape({ text: memory.content })}</pre></figure>
</section>

<section class="machines wide">
<div class="screen">${picture({
  name: 'machines',
  alt: machines.picture,
})}</div>
<div>
<h2>${machines.title}</h2>
<p class="lead">${machines.lead}</p>
</div>
</section>

<section class="yours">
<div class="wide">
<div>
<h2>${yours.title}</h2>
<p class="lead">${yours.lead}</p>
</div>
<ul class="tree" aria-label="${yours.treeLabel}">${yours.tree.map(([
  path,
  note,
]) => `<li><code>${path}</code><span>${note}</span></li>`).join('')}</ul>
<div><h3>${yours.hasTitle}</h3><ul class="ticks">${yours.has.map(text => `<li>${text}</li>`).join('')}</ul></div>
<div><h3>${yours.notTitle}</h3><ul class="dashes">${yours.not.map(text => `<li>${text}</li>`).join('')}</ul></div>
</div>
</section>

<section class="everything wide">
<h2>${everything.title}</h2>
<dl>${everything.list.map(([
  name,
  text,
]) => `<div><dt>${name}</dt><dd>${text}</dd></div>`).join('')}</dl>
</section>

<section class="install" id="install">
<div class="wide">
<div>
<h2>${install.title}</h2>
<p class="lead">${install.lead}</p>
</div>
<div class="commands">
<p><button type="button" class="quiet" data-copy="commands" data-copied="${install.copied}" aria-live="polite" hidden>${install.copy}</button></p>
<pre id="commands" tabindex="0">${escape({ text: INSTALL })}</pre>
</div>
<p class="then">${install.then} ${install.check[0]}<code>othrys setup check</code>${install.check[1]}</p>
<ul class="facts">${install.more.map(([
  title,
  text,
  url,
  link,
]) => `<li><h3>${title}</h3><p>${text} <a href="${url}">${link}</a></p></li>`).join('')}</ul>
</div>
</section>

<section class="questions wide">
<h2>${questions.title}</h2>
<div>${questions.list.map(([
  question,
  answer,
]) => `<details><summary>${question}</summary><p>${answer}</p></details>`).join('')}</div>
</section>
</main>

<footer>
<div class="wide">
<p class="closing">${end.title}</p>
<p class="actions"><a class="button" href="#install">${hero.start}</a>${starButton}</p>
<nav aria-label="Othrys">
<a href="${DOCS}/docs/othrys.md">${end.docs}</a>
<a href="${REPOSITORY}/tree/main/changelog">${end.changes}</a>
<a href="${DOCS}/CONTRIBUTING.md">${end.contributing}</a>
<a href="${DOCS}/SECURITY.md">${end.security}</a>
<a href="${DOCS}/THIRD-PARTY-NOTICES.md">${end.notices}</a>
</nav>
<p class="small">${end.credits}</p>
<p class="small">${end.made}</p>
</div>
</footer>
<script type="module">${script}</script>
</body>
</html>
`
}

export const renderMissing = ({ style }: { style: string }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Not here · Othrys</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${style}</style>
</head>
<body>
<header class="top wide"><a class="brand" href="/" aria-label="Othrys">${mark}<span>othrys</span></a></header>
<main class="wide"><section><h1>Nothing here</h1><p class="lead">This address has no page. The start page has everything there is.</p><p class="actions"><a class="button" href="/">Go to the start</a><a class="button plain" href="/pt/" lang="pt-BR" hreflang="pt-BR">Em português</a></p></section></main>
</body>
</html>
`
