import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { statfsSync } from 'node:fs'
import { legacyDshSettings } from './adopter.mjs'
import { openClawTimeoutMs, readOpenClawPlugins } from './openclaw-config.mjs'
import { redactSecret } from './redact.mjs'
import { formatBytes } from '../ui/js/storage.js'

const exec = promisify(execFile)
async function version(command) {
  try {
    const { stdout } = await exec(command, ['--version'], { timeout: command === 'openclaw' ? openClawTimeoutMs : 4000, maxBuffer: 64 * 1024 })
    const lines = stdout.trim().split('\n')
    return (lines.find(line => /^(?:OpenClaw\s+)?v?\d+\.\d+\.|^Python \d/i.test(line)) || lines[0]).slice(0,128)
  } catch { return null }
}

export async function doctor(store) {
  const checks = []
  const add = (id, label, status, detail) => checks.push({ id, label, status, detail })
  const [major, minor] = process.versions.node.split('.').map(Number)
  add('node', 'Node.js', major > 24 || (major === 24 && minor >= 9) ? 'pass' : 'fail', process.version)
  add('arch', '设备架构', ['arm64', 'x64'].includes(process.arch) && process.platform === 'linux' ? 'pass' : 'warn', process.platform + ' / ' + process.arch)
  const volume = statfsSync(store.root)
  const disk = {freeBytes:volume.bavail * volume.bsize, totalBytes:volume.blocks * volume.bsize}
  add('disk', '可用空间', disk.freeBytes >= 500 * 1024 ** 2 ? 'pass' : 'fail', formatBytes(disk.freeBytes) + ' 可用')
  try {
    for (const name of ['console-session', 'relay-session', 'internal-bridge']) store.key(name)
    add('state', '持久目录与私有密钥', 'pass', store.root)
  } catch { add('state', '持久目录与私有密钥', 'fail', '请检查目录属主与密钥文件权限') }
  const [python, openclaw] = await Promise.all([version('python3'), version('openclaw')])
  add('python', 'Python wheel 备选环境', python && /^Python 3\.(?:1\d|[2-9]\d)/.test(python) ? 'pass' : 'warn', python ?? '未检测到 Python 3')
  add('openclaw', 'OpenClaw CLI', openclaw ? 'pass' : 'warn', openclaw ? redactSecret(openclaw) : '未检测到可运行的 openclaw')
  try {
    const plugins = readOpenClawPlugins(store.config().openclaw.configPath)
    const entries = plugins.entries ?? {}
    add('plugin', '统一插件配置', entries['nas-app-relay']?.enabled === true ? 'pass' : 'warn',
      entries['nas-app-relay']?.enabled === true ? '已启用，实际加载状态以网关探针为准' : '尚未启用')
    const legacy = legacyDshSettings(plugins)
    const detail = legacy.oldFormat && !legacy.launchTokenFile ? '首批 DSH 插件，支持只读登记，原插件继续转发' : '已配置，可探测现有实例'
    add('legacy', '原 DSH 插件', 'pass', legacy.active ? detail : '未启用')
  } catch { add('plugin', 'OpenClaw 配置', 'warn', '无法解析当前 OpenClaw 插件配置，请在网关环境确认') }
  return { ok: checks.every(item => item.status !== 'fail'), arch: process.arch, platform: process.platform,
    nodeVersion: process.version, root: store.root, revision: store.routes().revision, disk, checks }
}
