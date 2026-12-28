// KEEP: Added to each page as it is served. Othrys cannot reach into a page without an origin, so this is its hand inside:
// it keeps the scroll position, sets light or dark, and in Comment turns a press into a place.
export const IN_THE_PAGE = `<script>
(() => {
  const tell = message => parent.postMessage(message, '*')
  const cut = (text, length) => (text ?? '').replace(/\\s+/g, ' ').trim().slice(0, length)
  let commenting = false, marks = [], pressed

  const layer = document.createElement('div')
  layer.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none'
  const shadow = layer.attachShadow({ mode: 'closed' })
  shadow.innerHTML = '<style>div{position:absolute;box-sizing:border-box;border:2px solid #997022;border-radius:6px;background:#f4c95d2b}div.near{border-style:dashed;background:none}b{position:absolute;top:-10px;left:-10px;min-width:18px;height:18px;border-radius:9px;background:#f4c95d;color:#17130a;font:700 11px/18px system-ui;text-align:center}</style><section></section><div class="near" hidden></div>'
  const drawn = shadow.querySelector('section'), near = shadow.querySelector('.near')

  const pathTo = element => {
    const steps = []
    for (let at = element; at && at !== document.documentElement; at = at.parentElement) {
      if (at.id) return ['#' + CSS.escape(at.id), ...steps].join(' > ')
      const alike = [...at.parentElement.children].filter(other => other.tagName === at.tagName)
      steps.unshift(at.tagName.toLowerCase() + (alike.length > 1 ? ':nth-of-type(' + (alike.indexOf(at) + 1) + ')' : ''))
    }
    return steps.join(' > ')
  }
  const wordsOf = element => {
    for (let at = element; at && at !== document.body; at = at.parentElement) {
      const words = cut(at.getAttribute('aria-label') || at.innerText || at.value || at.placeholder || at.alt, 160)
      if (words) return words
    }
    return cut(document.title, 160)
  }
  const cover = (box, element) => {
    const { left, top, width, height } = element.getBoundingClientRect()
    box.style.left = left + scrollX - 3 + 'px'
    box.style.top = top + scrollY - 3 + 'px'
    box.style.width = width + 6 + 'px'
    box.style.height = height + 6 + 'px'
  }
  const find = selector => { try { return document.querySelector(selector) } catch { return null } }
  const draw = () => {
    if (!layer.isConnected) document.documentElement.append(layer)
    drawn.replaceChildren(...marks.flatMap(({ selector, number }) => {
      const element = find(selector)
      if (!element) return []
      const box = document.createElement('div')
      box.append(Object.assign(document.createElement('b'), { textContent: number }))
      cover(box, element)
      return [box]
    }))
  }
  const placeAt = ({ clientX, clientY }) => {
    const element = document.elementFromPoint(clientX, clientY)
    return element && element !== document.documentElement ? element : document.body
  }
  const swallow = event => {
    if (!commenting) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'submit', 'change', 'input']) addEventListener(type, swallow, true)
  addEventListener('pointerdown', event => {
    if (!commenting) return
    event.stopImmediatePropagation()
    pressed = event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined
  }, true)
  addEventListener('pointercancel', () => { pressed = undefined }, true)
  addEventListener('pointerup', event => {
    if (!commenting) return
    event.stopImmediatePropagation()
    const still = pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 8
    pressed = undefined
    if (!still) return
    const element = placeAt(event)
    tell({ othrysPlace: { selector: pathTo(element).slice(0, 600), words: wordsOf(element) } })
  }, true)
  addEventListener('pointermove', event => {
    near.hidden = !commenting || event.pointerType === 'touch'
    if (!near.hidden) { if (!layer.isConnected) document.documentElement.append(layer); cover(near, placeAt(event)) }
  }, true)
  addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) return tell({ othrysEscape: true })
    if (!commenting || !['Enter', ' '].includes(event.key) || document.activeElement === document.body) return
    swallow(event)
    const element = document.activeElement
    tell({ othrysPlace: { selector: pathTo(element).slice(0, 600), words: wordsOf(element) } })
  }, true)

  addEventListener('keydown', event => { if (event.key === 'i' && (event.metaKey || event.ctrlKey)) tell({ othrysToggle: true }) })
  const topOf = element => element.getBoundingClientRect().top
  const staysPut = element => {
    for (let at = element; at; at = at.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(at).position)) return true
    return false
  }
  const firstInView = () => {
    for (let y = 8; y < innerHeight; y += 12) {
      const element = placeAt({ clientX: innerWidth / 2, clientY: y })
      if (element.getBoundingClientRect().height < innerHeight && !staysPut(element)) return element
    }
    return document.body
  }
  addEventListener('scroll', () => {
    const element = firstInView()
    tell({ othrysScroll: { x: scrollX, y: scrollY, selector: pathTo(element).slice(0, 600), top: topOf(element) } })
  }, { passive: true })
  addEventListener('resize', draw)
  new ResizeObserver(draw).observe(document.documentElement)
  addEventListener('message', ({ source, data }) => {
    const base = source === parent && data?.othrys
    if (!base) return
    commenting = base.commenting === true
    marks = base.marks ?? []
    near.hidden = true
    document.documentElement.style.colorScheme = base.scheme
    document.documentElement.style.cursor = commenting ? 'crosshair' : ''
    draw()
    // KEEP: a page that has just loaded can still have no size, and then it cannot scroll.
    const show = () => {
      if (!innerHeight) return requestAnimationFrame(show)
      if (base.scrollTo) {
        const readerMoved = scrollX || scrollY
        if (!readerMoved) {
          const { x, y, selector, top } = base.scrollTo
          const seen = selector && find(selector)
          scrollTo({ left: x, top: y, behavior: 'instant' })
          if (seen) scrollBy({ top: topOf(seen) - top, behavior: 'instant' })
        }
        tell({ othrysPlaced: true })
      }
      const shown = base.reveal && find(base.reveal)
      const root = document.documentElement
      if (!commenting) root.style.minHeight = ''
      if (!shown) return
      const place = shown.getBoundingClientRect()
      if (base.coversBottom) {
        const top = Math.max(0, place.top + scrollY - 24)
        if (top + innerHeight > root.scrollHeight) root.style.minHeight = top + innerHeight + 'px'
        scrollTo({ top, behavior: 'smooth' })
      } else if (place.top < 0 || place.bottom > innerHeight) shown.scrollIntoView({ block: 'center', behavior: 'smooth' })
      if (marks.some(({ selector }) => selector === base.reveal)) return
      if (!layer.isConnected) root.append(layer)
      cover(near, shown)
      near.hidden = false
      setTimeout(() => { near.hidden = true }, 2400)
    }
    requestAnimationFrame(show)
  })

  const queueChoice = ({ key, text } = {}) => {
    if (typeof key !== 'string' || typeof text !== 'string') return
    tell({ othrysChoice: { key: Array.from(key).slice(0, 200).join(''), text: cut(text, 2000) } })
  }
  window.othrys = { queueChoice }
  const savedVersionPromptKeys = new Map()
  window.lavish = { queuePrompt: value => {
    const text = cut(typeof value === 'string' ? value : value?.prompt, 2000)
    if (!savedVersionPromptKeys.has(text)) savedVersionPromptKeys.set(text, 'legacy:' + savedVersionPromptKeys.size)
    queueChoice({ key: savedVersionPromptKeys.get(text), text })
  } }
})()
</script>`
