const MOST_WARNINGS = 20
// A longer page is looked at from its top.
const MOST_LINES = 1500

// KEEP: The part of the script in frame.ts that looks for what is broken in a page, by fixed rules. It scrolls the page and ends its animations, so Othrys asks only a copy nobody sees. It never calls scrollIntoView, which would scroll Othrys around the copy as well.
// A warning that is wrong costs more than one that is missing: whatever a page may do on purpose stays out, such as a strip that moves, a window floating over another or a line that ends in dots.
export const LOOKS_BROKEN = String.raw`
  const SETTLES_MS = 300, TOLERANCE = 4, CUTS_A_LINE = 0.3, HIDES_TEXT = 0.3, SAME_LINE = 0.5, FAINT = 0.5, LONGEST_NAME = 60, AT_ONCE = 40
  const MEDIA = 'img, svg, canvas, video'
  const WITHOUT_WORDS = 'script, style, noscript, template, title, desc, option, textarea'
  const ON_PURPOSE = 'dialog, [popover], [aria-modal=true], [role=dialog], [role=menu], [role=listbox], [role=tooltip]'

  const looksBroken = async () => {
    const screenWidth = document.documentElement.clientWidth
    const styles = new Map()
    const styleOf = element => {
      if (!styles.has(element)) styles.set(element, getComputedStyle(element))
      return styles.get(element)
    }
    const onPage = ({ left, right, top, bottom }) => ({ left: left + scrollX, right: right + scrollX, top: top + scrollY, bottom: bottom + scrollY })
    const boxOf = element => onPage(element.getBoundingClientRect())
    const isShown = element => element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    const cutsAcross = element => ['hidden', 'clip'].includes(styleOf(element).overflowX)
    const cutsDown = element => ['hidden', 'clip'].includes(styleOf(element).overflowY)
    const holdsItsInside = element => styleOf(element).overflowX !== 'visible' || styleOf(element).overflowY !== 'visible'
    const ancestorsOf = element => element && element !== document.body && element !== document.documentElement
      ? [element, ...ancestorsOf(element.parentElement)] : []
    const holdersOf = element => {
      const holders = holdsItsInside(element) ? [element] : []
      let { position } = styleOf(element)
      for (const above of ancestorsOf(element.parentElement)) {
        if (position === 'fixed') break
        const style = styleOf(above)
        const isPassedBy = position === 'absolute' && style.position === 'static' && style.transform === 'none'
        if (isPassedBy) continue
        if (holdsItsInside(above)) holders.push(above)
        position = style.position
      }
      return holders
    }
    const shortened = words => words.length > LONGEST_NAME ? words.slice(0, LONGEST_NAME).replace(/\s+\S*$/, '') + '…' : words
    const nameOf = element => shortened(cut(element.getAttribute('aria-label') || element.innerText || element.textContent || element.alt || element.placeholder || element.value, 2 * LONGEST_NAME))
    const kindOf = element => element.matches(MEDIA) ? 'picture' : 'part'

    const texts = []
    let lineCount = 0
    const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (lineCount < ${MOST_LINES} && nodes.nextNode()) {
      const element = nodes.currentNode.parentElement
      if (!nodes.currentNode.data.trim() || element.closest(WITHOUT_WORDS) || !isShown(element)) continue
      const range = document.createRange()
      range.selectNodeContents(nodes.currentNode)
      const lines = [...range.getClientRects()].filter(({ width, height }) => width > 1 && height > 1).map(onPage)
      lineCount += lines.length
      if (lines.length) texts.push({ element, lines })
    }

    const warnings = []
    const warn = (kind, element, more = {}, place = element) =>
      warnings.push({ kind, about: nameOf(element), is: kindOf(element), ...more, place: placeOf(place) })

    const pageCuts = [document.documentElement, document.body].some(cutsAcross)
    const holdsAcross = element => styleOf(element).overflowX !== 'visible'
    const passesTheEdge = (element, { left, right }) => {
      const waitsOutside = left >= screenWidth && (pageCuts || ancestorsOf(element).some(above => styleOf(above).position === 'fixed'))
      return right > screenWidth + TOLERANCE && right > left && !waitsOutside
    }
    const boxRunsOut = element => !element.ownerSVGElement && (!pageCuts || element.matches(MEDIA)) && isShown(element)
      && passesTheEdge(element, boxOf(element)) && !holdersOf(element).some(holder => holder !== element && holdsAcross(holder))
    const wordsRunOut = ({ element, lines }) => !element.ownerSVGElement
      && lines.some(line => passesTheEdge(element, line)) && !holdersOf(element).some(holdsAcross)
    const runsOut = new Set([
      ...[...document.body.querySelectorAll('*')].filter(boxRunsOut),
      ...texts.filter(wordsRunOut).map(({ element }) => element),
    ])
    for (const element of runsOut) {
      if (![...runsOut].some(other => other !== element && other.contains(element))) warn('wide', element)
    }

    const isOutside = (line, box) => line.left >= box.right || line.right <= box.left || line.top >= box.bottom || line.bottom <= box.top
    const isCutBy = (line, box, across, down) => {
      const beside = Math.max(box.left - line.left, line.right - box.right)
      const below = Math.max(box.top - line.top, line.bottom - box.bottom)
      return !isOutside(line, box) && (across && beside > TOLERANCE || down && below > (line.bottom - line.top) * CUTS_A_LINE)
    }
    // With other words wholly outside, the box is a strip or a screen that moves, and its edge cuts on purpose.
    const moves = (holder, box, element) => texts.some(other => other.element !== element && holder.contains(other.element)
      && other.lines.every(line => isOutside(line, box)))
    const cutBy = ({ element, lines }) => {
      const drawing = element.ownerSVGElement && ancestorsOf(element).findLast(above => above.matches('svg'))
      if (drawing) return cutsAcross(drawing) && lines.some(line => isCutBy(line, boxOf(drawing), true, true)) ? drawing : undefined
      let across = true, down = true
      for (const holder of holdersOf(element)) {
        const endsInDots = [element, holder].some(one => styleOf(one).textOverflow !== 'clip' || !['none', ''].includes(styleOf(one).webkitLineClamp ?? ''))
        if (endsInDots) return
        const box = boxOf(holder)
        const isFolded = box.right - box.left < TOLERANCE || box.bottom - box.top < TOLERANCE
        if (isFolded) return
        across &&= !['auto', 'scroll'].includes(styleOf(holder).overflowX)
        down &&= !['auto', 'scroll'].includes(styleOf(holder).overflowY)
        const isCut = lines.some(line => isCutBy(line, box, across && cutsAcross(holder), down && cutsDown(holder)))
        if (isCut) return moves(holder, box, element) ? undefined : holder
      }
    }
    for (const text of texts) {
      if (cutBy(text)) warn('cut', text.element)
    }

    const pressable = document.createElement('style')
    pressable.textContent = '*{pointer-events:auto!important}'
    document.head.append(pressable)
    const shownPart = (element, line) => {
      const part = { ...line, left: Math.max(line.left, 0), right: Math.min(line.right, screenWidth) }
      for (const box of holdersOf(element).map(boxOf)) {
        part.left = Math.max(part.left, box.left)
        part.right = Math.min(part.right, box.right)
        part.top = Math.max(part.top, box.top)
        part.bottom = Math.min(part.bottom, box.bottom)
      }
      return part.right - part.left > 2 && part.bottom - part.top > 2 ? [part] : []
    }
    // In the middle of the screen a bar that stays at its edge covers nothing the reader cannot scroll away from it.
    const layersAt = (x, y) => {
      const isAtTheEdge = y - scrollY < innerHeight * 0.25 || y - scrollY > innerHeight * 0.75
      if (isAtTheEdge) scrollTo({ left: 0, top: y - innerHeight / 2, behavior: 'instant' })
      return document.elementsFromPoint(x - scrollX, y - scrollY)
    }
    const alphaOf = color => color.startsWith('rgba') || color.includes('/') ? parseFloat(color.split(/[,/]/).at(-1)) : 1
    const opacityOf = element => ancestorsOf(element).reduce((all, above) => all * styleOf(above).opacity, 1)
    const isSolid = element => {
      const style = styleOf(element)
      if (opacityOf(element) < 0.95 || element.matches('text, tspan')) return false
      if (element.ownerSVGElement) return /^rgb/.test(style.fill) && alphaOf(style.fill) * style.fillOpacity >= 0.95
      return alphaOf(style.backgroundColor) >= 0.95
    }
    const floats = element => ancestorsOf(element).some(above => {
      const { position, boxShadow } = styleOf(above)
      const box = above.getBoundingClientRect()
      const fillsTheScreen = position === 'fixed' && box.width > innerWidth / 2 && box.height > innerHeight / 2
      return above.matches(ON_PURPOSE) || fillsTheScreen || ['absolute', 'fixed'].includes(position) && boxShadow !== 'none'
    })
    const coverAt = (element, x, y) => {
      const layers = layersAt(x, y)
      const depth = layers.findIndex(layer => element.contains(layer))
      const drawsTheControl = layer => layer.closest('label')?.contains(element)
      return layers.slice(0, Math.max(depth, 0)).find(layer => !layer.contains(element) && !drawsTheControl(layer) && isSolid(layer))
    }
    const covers = new Map()
    const controls = [...document.querySelectorAll(CONTROLS)].filter(isShown).map(element => ({ element, lines: [boxOf(element)] }))
    for (const [index, { element, lines }] of [...texts, ...controls].entries()) {
      if (index % AT_ONCE === 0) await pause()
      const found = lines.flatMap(line => shownPart(element, line)).flatMap(({ left, right, top, bottom }) =>
        [0.1, 0.3, 0.5, 0.7, 0.9].flatMap(across => [0.3, 0.7].map(down =>
          coverAt(element, left + (right - left) * across, top + (bottom - top) * down))))
      const covered = found.filter(Boolean)
      const isHidden = covered.length > 0 && covered.length >= found.length * HIDES_TEXT
      if (!isHidden || floats(covered[0])) continue
      const hidden = covers.get(covered[0]) ?? new Map()
      covers.set(covered[0], hidden.set(element, covered.length === found.length))
    }
    for (const [cover, hidden] of covers) {
      const elements = [...hidden.keys()]
      const [first, ...others] = elements.filter(element => !elements.some(other => other !== element && other.contains(element)))
      const isWhollyHidden = hidden.get(first)
      warn('covered', first, { others: others.length, by: nameOf(cover) }, isWhollyHidden ? cover : first)
    }

    const isFaint = element => element.closest('[aria-hidden=true]') || opacityOf(element) * alphaOf(styleOf(element).color) < FAINT
    const shownLines = texts.filter(({ element }) => !isFaint(element)).flatMap(({ element, lines }) => lines.flatMap(line => shownPart(element, line)).map(line => ({ element, ...line })))
      .sort((one, other) => one.top - other.top)
    const collided = new Set()
    shownLines.forEach((one, index) => {
      for (const other of shownLines.slice(index + 1)) {
        if (other.top >= one.bottom) break
        if (one.element === other.element || collided.has(one.element) || collided.has(other.element)) continue
        const left = Math.max(one.left, other.left), right = Math.min(one.right, other.right)
        const bottom = Math.min(one.bottom, other.bottom)
        const lower = Math.min(one.bottom - one.top, other.bottom - other.top)
        if (right - left < TOLERANCE || bottom - other.top < lower * SAME_LINE) continue
        const x = (left + right) / 2, y = (other.top + bottom) / 2
        const layers = layersAt(x, y)
        const bothShow = [one, other].every(({ element }) => layers.some(layer => element.contains(layer)) && !coverAt(element, x, y))
        if (!bothShow) continue
        collided.add(one.element).add(other.element)
        warn('collides', one.element, { by: nameOf(other.element) })
      }
    })
    pressable.remove()
    scrollTo({ left: 0, top: 0, behavior: 'instant' })
    return warnings.slice(0, ${MOST_WARNINGS})
  }

  const tellWhatLooksBroken = async () => {
    await document.fonts.ready
    await new Promise(done => setTimeout(done, SETTLES_MS))
    for (const animation of document.getAnimations()) {
      const ends = animation.playbackRate > 0 && animation.effect?.getComputedTiming().endTime !== Infinity
      if (ends) animation.finish()
    }
    tell({ othrysWarnings: { width: innerWidth, found: await looksBroken() } })
  }
`
