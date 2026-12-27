const DARK = matchMedia('(prefers-color-scheme: dark)')
const PHONE = matchMedia('(max-width: 759px)')
const CALM = matchMedia('(prefers-reduced-motion: reduce)')
const COPIED_MS = 2_000
const APART_SECONDS = 0.1
const { connection } = navigator as { connection?: { saveData?: boolean } }
const isSaving = connection?.saveData

async function showStars() {
  const { stars } = await (await fetch('/stars')).json() as { stars: number | null }

  if (stars === null) {
    return
  }

  const number = new Intl.NumberFormat(
    'en',
    { notation: 'compact' },
  ).format(stars)

  for (const place of document.querySelectorAll('[data-stars]')) {
    place.textContent = number
  }

  for (const label of document.querySelectorAll<HTMLElement>('[data-stars-label]')) {
    label.textContent = label.dataset.starsLabel!.replace(
      '{stars}',
      number,
    )
  }
}

function addCopyButtons() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
    const words = button.textContent
    button.hidden = false
    button.addEventListener(
      'click',
      async () => {
        const source = document.getElementById(button.dataset.copy!)!

        try {
          await navigator.clipboard.writeText(source.innerText.trim())
        } catch {
          getSelection()!.selectAllChildren(source)

          return
        }

        button.textContent = button.dataset.copied!
        setTimeout(
          () => {
            button.textContent = words
          },
          COPIED_MS,
        )
      },
    )
  }
}

function addFilm() {
  const stage = document.querySelector<HTMLElement>('[data-stage]')!
  const button = document.querySelector<HTMLButtonElement>('[data-film-button]')!
  const films = [...stage.querySelectorAll('video')]
  let wanted = false
  let visible = false

  const shown = () => films.filter(film => film.offsetParent !== null)

  const load = () => shown().forEach(film => {
    const screen = film.dataset.film === 'phone' || PHONE.matches ? 'phone' : 'computer'
    const source = stage.dataset[`${screen}${DARK.matches ? 'Dark' : 'Light'}`]!

    if (film.getAttribute('src') !== source) {
      film.src = source
    }
  })

  const follow = () => {
    button.textContent = wanted ? button.dataset.pause! : button.dataset.play!

    if (!wanted || !visible) {
      films.forEach(film => film.pause())

      return
    }

    load()
    const playing = shown()
    const time = playing[0]?.currentTime ?? 0
    playing.forEach(film => {
      film.currentTime = time
      film.play().catch(() => undefined)
    })
  }

  const keepTogether = ({ film }: { film: HTMLVideoElement }) => {
    const [first] = shown()

    if (first && Math.abs(first.currentTime - film.currentTime) > APART_SECONDS) {
      film.currentTime = first.currentTime
    }
  }

  films.forEach(film => film.addEventListener(
    'playing',
    () => {
      film.classList.add('plays')
      keepTogether({ film })
    },
  ))
  films[0]!.addEventListener(
    'ended',
    () => {
      films.forEach(film => {
        film.currentTime = 0
      })
      follow()
    },
  )
  button.addEventListener(
    'click',
    () => {
      wanted = !wanted
      follow()
    },
  )
  button.hidden = false
  wanted = !CALM.matches && !isSaving

  for (const change of [
    DARK,
    PHONE,
  ]) {
    change.addEventListener(
      'change',
      () => {
        films.forEach(film => {
          film.classList.remove('plays')
          film.removeAttribute('src')
          film.load()
        })
        follow()
      },
    )
  }

  new IntersectionObserver(([entry]) => {
    visible = entry!.isIntersecting
    follow()
  }).observe(stage)
}

function loadPictures() {
  if (isSaving) {
    return
  }

  for (const picture of document.querySelectorAll('img')) {
    picture.loading = 'eager'
  }
}

function afterLoad() {
  loadPictures()
  addFilm()
}

addCopyButtons()
showStars().catch(() => undefined)

if (document.readyState === 'complete') {
  afterLoad()
} else {
  addEventListener(
    'load',
    afterLoad,
  )
}
