// KEEP: Chromium answers a page's light or dark questions with the computer's setting, not its frame's, so this part of the script in frame.ts answers them. The frame's name says how to start, since a page's script can ask before Othrys can send a message.
export const LIGHT_OR_DARK = String.raw`
  let scheme = ['light', 'dark'].find(known => known === window.name)
  const ALWAYS = '(min-width: 0px)', NEVER = '(max-width: -1px)'
  const answer = query => query.replace(/\(\s*prefers-color-scheme\s*(?::\s*([\w-]+)\s*)?\)/gi,
    (_, wanted) => !wanted || wanted.toLowerCase() === scheme ? ALWAYS : NEVER)
  const answers = new Map()
  const answerIn = (holder, field) => {
    const last = answers.get(holder)
    const asks = last && last.answered === holder[field] ? last.asks : holder[field]
    const answered = answer(asks)
    if (answered === holder[field]) return
    holder[field] = answered
    answers.set(holder, { asks, answered: holder[field] })
  }
  const rulesOf = sheet => { try { return sheet.cssRules } catch { return [] } }
  const mediaIn = rules => [...rules].flatMap(rule => [rule.media ?? [], mediaIn(rule.cssRules ?? [])].flat())
  const answeredSheets = new WeakMap()
  const answerStyles = () => {
    if (!scheme) return
    for (const sheet of document.styleSheets) {
      const rules = rulesOf(sheet)
      const asAnswered = scheme + rules.length
      if (answeredSheets.get(sheet) === asAnswered) continue
      answeredSheets.set(sheet, asAnswered)
      for (const media of [sheet.media, ...mediaIn(rules)]) answerIn(media, 'mediaText')
    }
    for (const source of document.querySelectorAll('picture > source[media]')) answerIn(source, 'media')
  }

  const askBrowser = window.matchMedia.bind(window)
  const questions = new Map()
  const questionAbout = query => {
    const matches = () => askBrowser(answer(query)).matches
    const list = new EventTarget()
    Object.defineProperties(list, { media: { value: query }, matches: { get: matches } })
    list.addListener = heard => list.addEventListener('change', heard)
    list.removeListener = heard => list.removeEventListener('change', heard)
    let last = matches()
    const tellChange = () => {
      if (matches() === last) return
      last = !last
      const change = Object.assign(new Event('change'), { matches: last, media: query })
      list.onchange?.(change)
      list.dispatchEvent(change)
    }
    return { list, tellChange }
  }
  window.matchMedia = asked => {
    const query = String(asked)
    if (!scheme || answer(query) === query) return askBrowser(query)
    if (!questions.has(query)) questions.set(query, questionAbout(query))
    return questions.get(query).list
  }
  const tellChanges = () => questions.forEach(({ tellChange }) => tellChange())
  addEventListener('resize', tellChanges)

  const follow = chosen => {
    if (!chosen) return
    scheme = window.name = chosen
    document.documentElement.style.colorScheme = chosen
    answerStyles()
    tellChanges()
  }
`
