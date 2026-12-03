const mediaPath = /^\.\/api\/v1\/store-media\/([a-z](?:[a-z0-9-]{0,61}[a-z0-9])?)\/[a-f0-9]{64}$/

export function storeMediaSrc(value, appId) {
  if (typeof value !== 'string') return null
  const match = mediaPath.exec(value)
  return match?.[0] === value && match[1] === appId ? value : null
}

export function updateStoreMedia(event) {
  const image = event.target
  const kind = image.dataset?.storeMedia
  if (event.type === 'load' && kind === 'icon') image.classList.add('store-media-loaded')
  if (event.type !== 'error') return
  if (kind === 'icon') image.remove()
  if (kind === 'screenshot') {
    const frame = image.closest('.shot-frame')
    const fallback = frame.nextElementSibling
    if (fallback?.hasAttribute('data-store-media-fallback')) {
      frame.hidden = true
      fallback.hidden = false
    } else {
      image.hidden = true
      frame.querySelector('[data-store-media-placeholder]').hidden = false
    }
  }
}
