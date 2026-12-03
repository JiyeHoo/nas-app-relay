import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validId } from './paths.mjs'
import { validateTemplate } from './template-schema.mjs'
export { validateTemplate } from './template-schema.mjs'

const templates = fileURLToPath(new URL('../../templates/', import.meta.url))
const icons = new Set(['dsh','xray','easynvr','assistant','files','notes','monitor','custom','media','terminal','music','photos'])
const previews = new Set(['dsh-chat','dsh-files','folders','document','notes','tags','albums','player','timeline','photo'])
const labels = new Map([['ai','AI 助手'],['files','文件与网盘'],['notes','笔记与效率']])

export function supportsStrategy(strategy, device = process) {
  return (!strategy.arch || strategy.arch.includes(device.arch)) && (!strategy.platform || strategy.platform.includes(device.platform))
}

function compatibility(data) {
  if (data.runtime?.adapter !== 'process' || !['dsh-launcher','generic-process'].includes(data.runtime.wrapper))
    return {compatible:false, compatibilityReason:'此应用需要先自行部署，再接入已有网页'}
  if ((data.supportedArch && !data.supportedArch.includes(process.arch)) ||
      !data.versions.some(release => release.strategies.some(strategy => supportsStrategy(strategy))))
    return {compatible:false, compatibilityReason:'当前设备没有可用安装包'}
  return {compatible:true}
}

function displayFields(data) {
  const category = data.category === 'ai-workspace' ? 'ai' : validId(data.category) ? data.category : 'other'
  return {
    shortDesc: typeof data.shortDesc === 'string' && data.shortDesc.trim() || data.summary || '',
    preferredStorage: data.preferredStorage === 'hdd' ? 'hdd' : null,
    defaultDataSubdir: typeof data.defaultDataSubdir === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(data.defaultDataSubdir) ? data.defaultDataSubdir : data.id,
    screenshots: Array.isArray(data.screenshots) ? data.screenshots.slice(0,8).filter(shot => shot && typeof shot.title === 'string' &&
      (previews.has(shot.preset) || /^assets\/previews\/[a-zA-Z0-9_-]+\.(?:svg|webp)$/.test(shot.src ?? '')))
      .map(shot => ({title:shot.title, ...(previews.has(shot.preset) ? {preset:shot.preset} : {src:shot.src})})) : [],
    icon: icons.has(data.icon) ? data.icon : data.id === 'dsh' ? 'dsh' : 'custom',
    category,
    categoryLabel: typeof data.categoryLabel === 'string' && data.categoryLabel.trim() || labels.get(category) || '其他应用',
    highlights: Array.isArray(data.highlights) ? data.highlights.filter(text => typeof text === 'string' && text.trim()) : [],
    firstUseHint: typeof data.firstUseHint === 'string' ? data.firstUseHint : '',
  }
}

export function templateInfo(data) {
  return {...data, ...displayFields(data), ...compatibility(data)}
}

export function listTemplates(directory = templates) {
  const entries = readdirSync(directory, {withFileTypes:true}).filter(item =>
    item.isDirectory() && !item.name.startsWith('.') && lstatSync(join(directory,item.name,'manifest.json'),{throwIfNoEntry:false})?.isFile())
  return entries.sort((a,b) => a.name.localeCompare(b.name)).map(item => {
    if (!validId(item.name)) throw new Error('无效的模板目录')
    const data = JSON.parse(readFileSync(join(directory,item.name,'manifest.json'), 'utf8'))
    if (data?.id !== item.name) throw new Error('无效的模板目录')
    return templateInfo(validateTemplate(data))
  })
}
