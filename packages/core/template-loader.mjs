import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validId } from './paths.mjs'

const templates = fileURLToPath(new URL('../../templates/', import.meta.url))
const icons = new Set(['dsh','xray','easynvr','files','notes','monitor','custom','media','terminal'])
const labels = new Map([['ai','AI 助手'],['files','文件与网盘'],['notes','笔记与效率']])

export function supportsStrategy(strategy, device = process) {
  return (!strategy.arch || strategy.arch.includes(device.arch)) && (!strategy.platform || strategy.platform.includes(device.platform))
}

function compatibility(data) {
  if (data.runtime?.adapter !== 'process' || data.runtime?.wrapper !== 'dsh-launcher')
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
      (['dsh-chat','dsh-files'].includes(shot.preset) || /^assets\/previews\/[a-zA-Z0-9_-]+\.(?:svg|webp)$/.test(shot.src ?? '')))
      .map(shot => ({title:shot.title, ...(['dsh-chat','dsh-files'].includes(shot.preset) ? {preset:shot.preset} : {src:shot.src})})) : [],
    icon: icons.has(data.icon) ? data.icon : data.id === 'dsh' ? 'dsh' : 'custom',
    category,
    categoryLabel: typeof data.categoryLabel === 'string' && data.categoryLabel.trim() || labels.get(category) || '其他应用',
    highlights: Array.isArray(data.highlights) ? data.highlights.filter(text => typeof text === 'string' && text.trim()) : [],
    firstUseHint: typeof data.firstUseHint === 'string' ? data.firstUseHint : '',
  }
}

export function listTemplates(directory = templates) {
  const entries = readdirSync(directory, {withFileTypes:true}).filter(item =>
    item.isDirectory() && !item.name.startsWith('.') && lstatSync(join(directory,item.name,'manifest.json'),{throwIfNoEntry:false})?.isFile())
  return entries.sort((a,b) => a.name.localeCompare(b.name)).map(item => {
    if (!validId(item.name)) throw new Error('无效的模板目录')
    const data = JSON.parse(readFileSync(join(directory,item.name,'manifest.json'), 'utf8'))
    if (data.schemaVersion !== 1 || data.id !== item.name || !data.versions.some(v => v.version === data.defaultVersion)) {
      throw new Error('无效的模板或默认版本')
    }
    for (const release of data.versions) {
      if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(release.version)) throw new Error('模板版本无效')
      for (const strategy of release.strategies) {
        if (!['npm', 'python-wheel'].includes(strategy.type) || !/^[a-f0-9]{64}$/.test(strategy.sha256) ||
            !/^https:\/\/(?:registry\.npmjs\.org|files\.pythonhosted\.org)\//.test(strategy.url)) throw new Error('模板缺少可信制品或 SHA-256')
      }
    }
    return {...data, ...displayFields(data), ...compatibility(data)}
  })
}
