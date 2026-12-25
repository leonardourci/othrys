// Added to each page as it is served: a new version opens where the one before it was scrolled to.
export const KEEPS_ITS_PLACE = `<script>
addEventListener('scroll', () => parent.postMessage({ othrysScroll: { x: scrollX, y: scrollY } }, '*'), { passive: true })
addEventListener('message', ({ source, data }) => {
  if (source === parent && data?.othrysScrollTo) scrollTo(data.othrysScrollTo.x, data.othrysScrollTo.y)
})
</script>`
