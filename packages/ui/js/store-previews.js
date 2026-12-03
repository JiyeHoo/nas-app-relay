import { esc } from './components.js'
import { storeMediaSrc } from './store-media.js'

const lines = '<path class="mini-rule" d="M16 29h69m-69 8h95m-95 8h74"/>'
const folders = '<g fill="currentColor" opacity=".7"><path d="M12 26h13l4 4h19v20H12z"/><path d="M57 26h13l4 4h19v20H57z"/><path d="M101 26h13l4 4h19v20h-36z"/></g><g class="mini-text"><text x="13" y="61">文档</text><text x="58" y="61">照片</text><text x="102" y="61">音乐</text></g>'
const cover = '<rect x="9" y="16" width="43" height="48" rx="5" fill="#b8c6e8"/><circle cx="30" cy="38" r="12" fill="#344765"/><circle cx="30" cy="38" r="3" fill="#f4bfad"/><rect x="59" y="16" width="35" height="48" rx="5" fill="#e4b3a5"/><path d="m59 57 17-31 18 25" fill="#a26254"/><rect x="101" y="16" width="37" height="48" rx="5" fill="#bae0d0"/><path d="m105 58 15-33 15 33" fill="#417461"/>'
const photo = '<rect x="8" y="13" width="132" height="55" rx="4" fill="#c6e6e5"/><circle cx="105" cy="28" r="9" fill="#ffe49a"/><path d="m8 63 35-33 38 29 19-16 40 22v3H8z" fill="#6ea49c"/><path d="m8 66 41-19 33 16 25-11 33 12v4H8z" fill="#508579"/>'
const art = {
  'dsh-chat':'<rect x="9" y="16" width="68" height="12" rx="5" class="mini-brand"/><text x="14" y="24" class="mini-text">整理工作区里的文档</text><rect x="35" y="34" width="103" height="27" rx="5" class="mini-panel"/><path class="mini-rule" d="M44 43h71m-71 7h50"/><circle cx="20" cy="43" r="6" fill="currentColor"/>',
  'dsh-files':'<rect x="8" y="13" width="46" height="55" rx="3" class="mini-panel"/><g class="mini-text"><text x="12" y="25">工作区</text><text x="12" y="36">▸ docs</text><text x="12" y="47">▸ media</text></g><rect x="59" y="13" width="81" height="55" rx="3" fill="#162635"/><g fill="#90e7bd" font-family="monospace" font-size="6"><text x="64" y="27">workspace $ ls</text><text x="64" y="38">docs/   media/</text><text x="64" y="51">› _</text></g>',
  'folders':folders,
  'document':'<rect x="28" y="10" width="94" height="58" rx="4" class="mini-panel"/><g transform="translate(23,7) scale(.72)">'+lines+'</g><path fill="currentColor" opacity=".35" d="M37 49h48v7H37z"/>',
  'notes':'<rect x="13" y="12" width="125" height="25" rx="4" class="mini-panel"/><rect x="13" y="42" width="125" height="24" rx="4" class="mini-brand"/><path class="mini-rule" d="M21 20h44m-44 8h83m-83 22h36m-36 7h65"/>',
  'tags':'<rect x="13" y="17" width="63" height="43" rx="4" class="mini-panel"/><path d="m17 55 18-20 11 10 9-7 17 17z" fill="currentColor" opacity=".35"/><rect x="84" y="19" width="44" height="13" rx="6" class="mini-brand"/><text x="91" y="28" class="mini-text"># 灵感</text><rect x="84" y="39" width="50" height="13" rx="6" class="mini-panel"/><text x="91" y="48" class="mini-text"># 阅读</text>',
  'albums':cover, 'player':'<rect x="13" y="16" width="44" height="44" rx="5" fill="#d6afc1"/><circle cx="35" cy="38" r="13" fill="#69536f"/><circle cx="35" cy="38" r="3" fill="#fdcfb8"/><path class="mini-rule" d="M67 24h53m-53 8h36m-36 16h67"/><circle cx="99" cy="48" r="3" fill="currentColor"/><path d="m90 55 7 4-7 4z" fill="currentColor"/>',
  'timeline':'<g transform="scale(.48)">'+photo+'</g><g transform="translate(73) scale(.48)">'+photo+'</g><g transform="translate(0 35) scale(.48)">'+photo+'</g><g transform="translate(73 35) scale(.48)">'+photo+'</g>',
  'photo':photo,
}
const plannedShots = {
  filebrowser:[['文件夹与资料','folders'],['在线文档预览','document']], memos:[['笔记时间线','notes'],['标签与图片附件','tags']],
  navidrome:[['专辑与歌单','albums'],['音乐播放器','player']], photos:[['照片时间轴','timeline'],['大图浏览','photo']],
}
function legacyFrame(shot, attributes = '') {
  if (!shot) return ''
  let visual
  if (Object.hasOwn(art,shot.preset)) visual = '<svg class="shot-art" viewBox="0 0 148 76" aria-hidden="true">'+art[shot.preset]+'</svg>'
  else if (/^assets\/previews\/[a-zA-Z0-9_-]+\.(?:svg|webp)$/.test(shot.src || '')) visual='<img src="./'+esc(shot.src)+'" alt="">'
  else return ''
  return `<figure class="shot-frame"${attributes}><div class="shot-bar" aria-hidden="true"><i></i><i></i><i></i></div>${visual}<figcaption>${esc(shot.title)}</figcaption></figure>`
}

export function gallery(template,preview) {
  const shots = preview ? (plannedShots[template.id] || []).map(([title,preset])=>({title,preset})) : template.screenshots || []
  const media = template.media?.screenshots
  const remote = !preview && Array.isArray(media) ? media.slice(0,8).flatMap((shot,index)=>{
    const source = storeMediaSrc(shot?.src, template.id)
    if (!source) return []
    const title = esc((typeof shot.title === 'string' && shot.title.trim()) || '应用截图')
    return `<div class="store-screenshot"><figure class="shot-frame">
      <img class="store-shot-image" data-store-media="screenshot" src="${source}" alt="${title}" loading="lazy" decoding="async">
      <div class="shot-unavailable" data-store-media-placeholder hidden>截图暂不可用</div><figcaption>${title}</figcaption>
    </figure>${legacyFrame(shots[index], ' data-store-media-fallback hidden')}</div>`
  }) : []
  if (remote.length) {
    const carousel = remote.length > 1
    return `<section class="store-gallery"><h4>应用界面预览</h4><div class="shot-gallery store-screenshots${carousel?' scrollable':''}"${carousel?' tabindex="0" role="group" aria-label="应用截图，可横向滚动"':''}>${remote.join('')}</div></section>`
  }
  const frames = shots.map(shot=>legacyFrame(shot)).join('')
  return frames ? '<section class="store-gallery"><h4>应用界面预览</h4><div class="shot-gallery">'+frames+'</div></section>' : ''
}
