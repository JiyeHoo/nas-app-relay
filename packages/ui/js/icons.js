import { storeMediaSrc } from './store-media.js'

const globe = '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>'
const graph = '<path d="M2 12h4l3-8 6 16 3-8h4"/>'
const paths = {
  apps: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
  library: '<path d="m6 3-3 4v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-3-4H6Z"/><path d="M3 7h18m-5 3a4 4 0 0 1-8 0"/>',
  routes: globe,
  guide: '<circle cx="12" cy="12" r="9"/><path d="M9.2 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4m0 3h.01"/>',
  settings: '<path d="m9.4 3 .6-1h4l.6 2 2 .9 2.1-.4 2.2 3.7-1.4 1.6v3.1l1.4 1.7-2.2 3.8-2.1-.4-2 .9-.6 2.1h-4L9.4 19l-2-.9-2.1.4-2.2-3.8L4.5 13v-3L3.1 8.3l2.2-3.8 2.1.4 2-.9Z"/><circle cx="12" cy="11.5" r="3"/>',
  tasks: graph,
  link: '<path d="m10 13 4-4m-1 6 2 2a4 4 0 0 0 6-6l-3-3m-6 3-2-2a4 4 0 0 0-6 6l3 3" transform="rotate(-90 12 12)"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2.3"/><path d="M11.5 18h1"/>',
  lan: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4m-4 0h8"/>',
  open: '<path d="M15 3h6v6m0-6L11 13m-1-8H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h1m-1 10h1"/>',
  check: '<path d="M21 11v1a9 9 0 1 1-5.4-8.2M21 4l-9 9-3-3"/>',
  disk: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5M3 12c0 1.7 4 3 9 3s9-1.3 9-3"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  box: '<path d="m12 2 9 5v10l-9 5-9-5V7Zm0 10v10M3 7l9 5 9-5M7.5 4.5l9 5"/>',
  book: '<path d="M12 5c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1v14"/>',
  shield: '<path d="m12 2 8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5Z"/><path d="m8.5 12 2.5 2.5 5-5"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  assistant: '<path d="M20 10.5c0 4.1-3.6 7-8.2 7H9l-5 3 .9-5.3A6.7 6.7 0 0 1 3 10.5c0-4.2 3.8-7.5 8.5-7.5S20 6.3 20 10.5Z"/><path d="M8 10h.01m4 0h.01m4 0h.01"/>',
  files: '<path d="M3 7V5a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v2M3 8h16a2 2 0 0 1 2 2l-2 9H5a2 2 0 0 1-2-2Z"/>',
  notes: '<path d="M6 3h10l3 3v12l-4 3H6a1 1 0 0 1-1-1V4l1-1Zm3 5h6m-6 4h6m-6 4h3m3 5v-4h4"/>',
  music: '<path d="M9 18V6l11-3v12M9 9l11-3"/><ellipse cx="6" cy="18" rx="3" ry="2.5"/><ellipse cx="17" cy="15" rx="3" ry="2.5"/>',
  photos: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m4 18 6-6 3 3 4-5 4 5"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-13h-8z"/>',
  monitor: graph, custom: globe,
  media: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m10 8 6 4-6 4Z"/>',
  terminal: '<rect x="2" y="3" width="20" height="18" rx="3"/><path d="m6 8 4 4-4 4m7 0h4"/>',
}

export const appIconNames = Object.freeze(['dsh','xray','easynvr','assistant','files','notes','monitor','custom','media','terminal','music','photos'])

const appIconImages = {
  dsh: { path: './assets/deepseek-harness/icon-192.png', size: 192 },
  easynvr: { path: './assets/easynvr/icon.png', size: 1024 },
}

export function icon(name) {
  const path = Object.hasOwn(paths, name) ? paths[name] : paths.custom
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${path}</svg>`
}

export function storeIconName(template) {
  return template?.id === 'xray-proxy' ? 'xray' : template?.icon || template?.id || 'custom'
}

export function installedIconName(app, template) {
  if (app.templateId === 'xray-proxy') return 'xray'
  if (app.templateId === 'dsh') return 'dsh'
  if (app.templateId === 'camera-viewer') return 'easynvr'
  // Earlier custom registrations stored the generic AI assistant icon as "dsh".
  if (app.templateId === 'custom' && app.icon === 'dsh') return 'assistant'
  return app.icon || template?.icon || 'custom'
}

export function appIcon(name, size = 52, template) {
  const key = appIconNames.includes(name) ? name : 'custom'
  const scale = size <= 32 ? ' mini' : size < 42 ? ' compact' : size === 42 ? ' sm' : size < 52 ? ' medium' : size >= 64 ? ' lg' : ''
  const image = Object.hasOwn(appIconImages, key) ? appIconImages[key] : null
  const xrayMark = '<img class="xray-light" src="./assets/xray/logo-light.svg" width="1000" height="1000" alt=""><img class="xray-dark" src="./assets/xray/logo-dark.svg" width="1000" height="1000" alt="">'
  const mark = image
    ? `<img src="${image.path}" width="${image.size}" height="${image.size}" alt="">`
    : icon(key)
  const media = storeMediaSrc(template?.media?.icon, template?.id)
  const storeImage = media ? `<img class="store-media-icon" data-store-media="icon" src="${media}" alt="" loading="lazy" decoding="async">` : ''
  return `<span class="app-emblem ${key}${scale}" aria-hidden="true">${key === 'xray' ? xrayMark : mark}${storeImage}</span>`
}
