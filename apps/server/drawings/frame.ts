import { LIGHT_OR_DARK } from './light-or-dark.ts'
import { LOOKS_BROKEN } from './looks-broken.ts'
import { LONGEST_SELECTOR, MOST_STEPS } from './steps.ts'

// KEEP: Added to the start of each page as it is served, so a press counts from the moment its button shows. Othrys cannot reach into a page without an origin, so this is its hand inside:
// it keeps the scroll position, sets light or dark, in Comment turns a press into a place, shows a mark only while its
// place is on screen, and repeats the owner's presses to bring a place back.
export const IN_THE_PAGE = `<script>
(() => {
  const tell = message => parent.postMessage(message, '*')
  const cut = (text, length) => (typeof text === 'string' ? text : '').replace(/\\s+/g, ' ').trim().slice(0, length).trim()
  const APPLE_PLATFORM = /Mac|iPhone|iPad/.test(navigator.platform)
  let commenting = false, hasComposer = false, repeating = false, marks = [], steps = [], pressed, asked
  const commented = new Map()
${LIGHT_OR_DARK}
  const layer = document.createElement('div')
  layer.popover = 'manual'
  layer.style.cssText = 'display:block;position:absolute;inset:0 auto auto 0;width:0;height:0;margin:0;border:0;padding:0;overflow:visible;background:none;z-index:2147483647;pointer-events:none'
  const shadow = layer.attachShadow({ mode: 'closed' })
  shadow.innerHTML = '<style>div{position:absolute;box-sizing:border-box;border:2px solid #997022;border-radius:6px;background:#f4c95d2b}div.near{border-style:dashed;background:none}b{position:absolute;top:-10px;left:-10px;box-sizing:border-box;min-width:18px;padding:0 4px;white-space:nowrap;height:18px;border-radius:9px;background:#f4c95d;color:#17130a;font:700 11px/18px system-ui;text-align:center}</style><section></section><div class="near" hidden></div>'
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
    return cut(document.title, 160) || pathTo(element)
  }
  const partsAround = element => {
    const parts = [], names = []
    const tagOf = at => at.tagName.toLowerCase() + (at.id ? '#' + at.id : at.classList[0] ? '.' + at.classList[0] : '')
    for (let at = element.parentElement; at && at !== document.body && parts.length < 3; at = at.parentElement) {
      const name = cut(at.getAttribute('aria-label') || at.querySelector('h1,h2,h3,h4,h5,h6,legend,summary,caption')?.textContent, 60)
      if (!name || names.includes(name)) continue
      names.push(name)
      parts.unshift(tagOf(at) + ' “' + name + '”')
    }
    return cut([...parts, tagOf(element)].join(' › '), 400)
  }
  const placeOf = element => {
    const place = {
      selector: pathTo(element).slice(0, ${LONGEST_SELECTOR}),
      words: wordsOf(element),
      inside: partsAround(element),
      steps: steps.length > ${MOST_STEPS} ? undefined : [...steps],
    }
    commented.set(place.selector + place.words, element)
    return place
  }
  const cover = (box, element) => {
    const { left, top, width, height } = element.getBoundingClientRect()
    box.style.left = left + scrollX - 3 + 'px'
    box.style.top = top + scrollY - 3 + 'px'
    box.style.width = width + 6 + 'px'
    box.style.height = height + 6 + 'px'
  }
  const find = selector => { try { return document.querySelector(selector) } catch { return null } }
  // Numbers may move on: a clock or a counter that ticks is still the place the owner commented.
  const saysTheSame = (one, other) => one.replace(/\\d+/g, '0') === other.replace(/\\d+/g, '0')
  const elementOf = ({ selector, words }) => [commented.get(selector + words), find(selector)]
    .find(element => element?.isConnected && (!words || saysTheSame(wordsOf(element), words)))
  const onScreen = element => element.checkVisibility?.({ opacityProperty: true }) !== false
    && [...element.getClientRects()].some(rect => {
      const left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth)
      const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight)
      const inside = [0.5, 0.1, 0.9]
      return left < right && top < bottom && inside.some(across => inside.some(down => element.contains(
        document.elementFromPoint(left + (right - left) * across, top + (bottom - top) * down))))
    })

  // A dialog or popover of the page opens above everything, so the marks open once more above it.
  let below = []
  const putOnTop = () => {
    if (!layer.isConnected) document.documentElement.append(layer)
    if (!layer.showPopover) return
    const open = [...document.querySelectorAll(':modal, :popover-open')].filter(element => element !== layer)
    const isOpen = layer.matches(':popover-open')
    if (isOpen && open.length === below.length && open.every((element, index) => element === below[index])) return
    below = open
    if (isOpen) layer.hidePopover()
    layer.showPopover()
  }
  const draw = () => {
    if (!marks.length) return drawn.replaceChildren()
    putOnTop()
    const numbers = new Map()
    for (const mark of marks) {
      const element = elementOf(mark)
      if (element && onScreen(element)) numbers.set(element, [...numbers.get(element) ?? [], mark.number])
    }
    drawn.replaceChildren(...[...numbers].map(([element, shown]) => {
      const box = document.createElement('div')
      box.append(Object.assign(document.createElement('b'), { textContent: shown.join(', ') }))
      cover(box, element)
      return box
    }))
  }
  let drawsNext = false
  const drawSoon = () => {
    if (drawsNext) return
    drawsNext = true
    requestAnimationFrame(() => { drawsNext = false; draw() })
  }
  const placeAt = ({ clientX, clientY }) => {
    const element = document.elementFromPoint(clientX, clientY)
    return element && element !== document.documentElement ? element : document.body
  }
  const picking = () => commenting && !repeating
  const swallow = event => {
    if (!picking()) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'submit', 'change', 'input']) addEventListener(type, swallow, true)
  addEventListener('pointerdown', event => {
    if (!picking()) return
    event.stopImmediatePropagation()
    pressed = event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined
  }, true)
  addEventListener('pointercancel', () => { pressed = undefined }, true)
  addEventListener('pointerup', event => {
    if (!picking()) return
    event.stopImmediatePropagation()
    const still = pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 8
    pressed = undefined
    if (still) tell({ othrysPlace: placeOf(placeAt(event)) })
  }, true)
  addEventListener('pointermove', event => {
    near.hidden = !commenting || event.pointerType === 'touch'
    if (!near.hidden) { putOnTop(); cover(near, placeAt(event)) }
  }, true)
  addEventListener('keydown', event => {
    // The same keys as 'drawing-comment' in apps/web/src/shared/shortcuts.ts, for when the page has the focus.
    if (event.code === 'KeyC' && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) tell({ othrysToggle: true })
      return
    }
    // The same keys as 'focus-composer' in apps/web/src/shared/shortcuts.ts.
    const command = APPLE_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    const focusesComposer = event.key?.toLowerCase() === 'l' && command && !event.altKey && !event.shiftKey && !event.isComposing
    if (hasComposer && focusesComposer) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return tell({ othrysComposer: true })
    }
    if (event.key === 'Escape' && !event.defaultPrevented) return tell({ othrysEscape: true })
    if (!commenting || !['Enter', ' '].includes(event.key) || document.activeElement === document.body) return
    swallow(event)
    tell({ othrysPlace: placeOf(document.activeElement) })
  }, true)

  const CONTROLS = 'button,a,input,select,textarea,label,option,[onclick],[role=button],[role=radio],[role=checkbox],[role=option],[role=tab]'
  // A choice answers the words before its control. They are read before the page hears the press, which may draw it anew.
  const questionOf = pressed => {
    const control = pressed.closest(CONTROLS) ?? pressed
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    texts.currentNode = control
    while (texts.previousNode()) {
      let asks = texts.currentNode.parentElement
      const isWords = texts.currentNode.data.trim() && asks.getClientRects().length && !asks.closest(CONTROLS)
      if (!isWords) continue
      while (getComputedStyle(asks).display.startsWith('inline') && !asks.parentElement.contains(control)) asks = asks.parentElement
      return asks
    }
    return control
  }
  const byOwner = ({ isTrusted, target }) => isTrusted && !repeating && target instanceof Element
  const keep = step => { if (steps.length <= ${MOST_STEPS}) steps.push(step) }
  addEventListener('click', event => {
    if (!byOwner(event)) return
    const control = event.target.closest('label')?.control
    const pressesItsControlNext = control && !control.contains(event.target)
    const leavesThePage = /^(https?|mailto|tel):/i.test(event.target.closest('a')?.getAttribute('href') ?? '')
    if (!pressesItsControlNext && !leavesThePage) keep(pathTo(event.target).slice(0, ${LONGEST_SELECTOR}))
    asked = placeOf(questionOf(event.target))
  }, true)
  addEventListener('input', event => {
    if (!byOwner(event)) return
    const field = event.target
    const holdsText = 'value' in field && !['checkbox', 'radio', 'file', 'password'].includes(field.type)
    if (holdsText) {
      const selector = pathTo(field).slice(0, ${LONGEST_SELECTOR})
      const last = steps.at(-1)
      if (Array.isArray(last) && last[0] === selector) steps.pop()
      keep([selector, field.value.slice(0, 200)])
    }
    asked = placeOf(questionOf(field))
  }, true)

  const pause = () => new Promise(done => setTimeout(done, 20))
  const soon = async look => {
    for (let tries = 0; tries < 50; tries++) {
      const found = look()
      if (found) return found
      await pause()
    }
  }
  const press = element => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent
      element.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, composed: true }))
    }
  }
  const fillIn = (element, value) => {
    element.value = value
    for (const type of ['input', 'change']) element.dispatchEvent(new Event(type, { bubbles: true }))
  }
  // A page has no network and nothing saved, so a fresh one that gets the same presses shows the same thing.
  const repeat = async path => {
    repeating = true
    for (const step of path) {
      const [selector, value] = Array.isArray(step) ? step : [step]
      const element = await soon(() => find(selector))
      if (!element) break
      if (value === undefined) press(element)
      else fillIn(element, value)
      keep(step)
      await pause()
    }
    repeating = false
  }
  const bringIntoView = place => {
    const element = elementOf(place)
    if (element && !onScreen(element)) element.scrollIntoView({ block: 'center', behavior: 'instant' })
    return element && onScreen(element) ? element : undefined
  }
  let shownNow
  // Another width moves the shown place, and it changes a moment after the press that asks for the place.
  addEventListener('resize', () => {
    if (!shownNow?.isConnected) return
    shownNow.scrollIntoView({ block: 'center', behavior: 'instant' })
    if (!commenting) cover(near, shownNow)
  })
  const reveal = async place => {
    let shown = bringIntoView(place)
    // The page then loads fresh, and Othrys asks for the place again.
    const needsFreshPage = !shown && !place.keepsPage
    if (needsFreshPage && (steps.length || repeating)) return location.reload()
    if (needsFreshPage) await repeat(place.steps ?? [])
    shown ??= await soon(() => bringIntoView(place))
    tell({ othrysRevealed: { pressedAt: place.pressedAt, shown: !!shown } })
    shownNow = shown
    setTimeout(() => { if (shownNow === shown) shownNow = undefined }, 2400)
    if (!shown || marks.some(mark => elementOf(mark) === shown)) return
    putOnTop()
    cover(near, shown)
    near.hidden = false
    setTimeout(() => { near.hidden = true }, 2400)
  }
  const keepAboveChat = place => {
    const root = document.documentElement
    const top = Math.max(0, (elementOf(place)?.getBoundingClientRect().top ?? 0) + scrollY - 24)
    if (top + innerHeight > root.scrollHeight) root.style.minHeight = top + innerHeight + 'px'
    scrollTo({ top, behavior: 'smooth' })
  }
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
    tell({ othrysScroll: { x: scrollX, y: scrollY, selector: pathTo(element).slice(0, ${LONGEST_SELECTOR}), top: topOf(element) } })
  }, { passive: true })
  for (const type of ['resize', 'scroll', 'toggle', 'transitionend', 'animationend', 'change', 'focusin', 'focusout', 'hashchange']) {
    addEventListener(type, ({ target }) => { if (target !== layer) drawSoon() }, { capture: true, passive: true })
  }
  new ResizeObserver(drawSoon).observe(document.documentElement)
  new MutationObserver(changes => {
    drawSoon()
    if (changes.some(({ type }) => type !== 'attributes')) answerStyles()
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  addEventListener('message', ({ source, data }) => {
    const base = source === parent && data?.othrys
    if (!base) return
    commenting = base.commenting === true
    hasComposer = base.hasComposer === true
    marks = base.marks ?? []
    near.hidden = true
    follow(base.scheme)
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
      if (!commenting) document.documentElement.style.minHeight = ''
      if (base.keepAboveChat) keepAboveChat(base.keepAboveChat)
      if (base.reveal) reveal(base.reveal)
    }
    requestAnimationFrame(show)
  })

${LOOKS_BROKEN}
  addEventListener('message', ({ source, data }) => {
    if (source === parent && data?.othrysCheck === true) tellWhatLooksBroken()
  })

  const queueChoice = ({ key, text } = {}) => {
    if (repeating || typeof key !== 'string' || typeof text !== 'string') return
    const place = asked ?? placeOf(document.body)
    tell({ othrysChoice: { key: Array.from(key).slice(0, 200).join(''), text: cut(text, 2000), place } })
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
