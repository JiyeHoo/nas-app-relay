import { fileURLToPath } from 'node:url'

const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'SystemError'])
const errorCodes = new Set(['EACCES', 'EPERM', 'ENOENT', 'ELOOP', 'EMFILE', 'ENFILE', 'ENOMEM',
  'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE', 'ERR_INVALID_CHAR', 'ERR_INVALID_HTTP_TOKEN',
  'ERR_HTTP_INVALID_HEADER_VALUE', 'ERR_INVALID_PROTOCOL', 'ERR_SOCKET_BAD_PORT',
  'ERR_SOCKET_CLOSED', 'ERR_STREAM_DESTROYED', 'ERR_UNESCAPED_CHARACTERS'])

const sources = new Map()
for (const name of ['index.js', 'proxy.mjs', 'hot-routes.mjs']) {
  const url = new URL(name, import.meta.url)
  sources.set(url.href, name)
  sources.set(fileURLToPath(url), name)
}

function pluginFrame(stack) {
  if (typeof stack === 'string') {
    for (const line of stack.split('\n').slice(1)) {
      const match = /^\s+at (?:.* \()?((?:file:\/\/\/|\/)[^\r\n]+?):(\d{1,6}):\d+\)?$/.exec(line)
      const name = match && sources.get(match[1])
      if (name) return `${name}:${match[2]}`
    }
  }
  return 'unknown'
}

export function upgradeDiagnostics(warn, now = Date.now) {
  const recent = new Map()
  return (stage, error) => {
    try {
      const rawName = error?.name
      const rawCode = error?.code
      const name = errorNames.has(rawName) ? rawName : 'unknown'
      const code = errorCodes.has(rawCode) ? rawCode : 'unknown'
      const source = pluginFrame(error?.stack)
      const reason = `stage=${stage} name=${name} code=${code} source=${source}`
      const time = now()
      for (const [key, until] of recent) if (until <= time) recent.delete(key)
      if (recent.has(reason) || recent.size >= 128) return
      recent.set(reason, time + 60_000)
      warn('nas-app-relay: WebSocket upgrade failed ' + reason)
    } catch {
      // Diagnostics must never interrupt the gateway's 503 response.
    }
  }
}
