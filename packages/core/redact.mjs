// Redact structured settings, shell assignments, URLs and HTTP headers before
// text reaches a browser, a task record or any runtime log.
export function redactSecret(text) {
  return String(text)
    .replace(/(?:\u001b\[[\d;]*[A-Za-z])/g, '')
    .replace(/((?:["']?(?:authorization|proxy-authorization|cookie|set-cookie|x-relay-bridge-secret)["']?\s*:\s*))[^\r\n]+/gi, '$1[redacted]')
    .replace(/(\bBearer\s+)\S+/gi, '$1[redacted]')
    .replace(/([?&]token=)[^\s&#"']+/gi, '$1[redacted]')
    .replace(/(["']?\b(?:[\w-]+[_-])?(?:token|api[_-]?key|secret|password)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi, '$1[redacted]')
    .replace(/\bsk-[\w-]{6,}/g, '[redacted]')
}
