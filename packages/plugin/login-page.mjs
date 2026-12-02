import { createHash } from 'node:crypto'

export const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }

const script = `
const form = document.querySelector('form')
form.addEventListener('submit', async event => {
  event.preventDefault()
  const input = form.querySelector('input')
  const credential = input.value.trim()
  input.value = ''
  if (!credential) return
  const button = form.querySelector('button')
  const status = form.querySelector('[role=status]')
  button.disabled = true
  status.textContent = '正在验证…'
  try {
    const response = await fetch(form.dataset.endpoint, {
      method: 'POST', headers: { Authorization: 'Bearer ' + credential },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error'
    })
    if (response.status === 204) location.replace(form.dataset.mount + '/')
    else status.textContent = response.status === 503 ? '应用暂时不可用，请检查服务状态。' : '登录失败，请检查访问令牌和入口地址。'
  } catch {
    status.textContent = '连接失败，请重试。'
  } finally {
    button.disabled = false
  }
})`
const css = `
:root {color-scheme:light dark;font:16px/1.6 system-ui,sans-serif}
body {display:grid;place-items:center;margin:0;min-height:100svh;background:#edf3f3;color:#20343a}
main {box-sizing:border-box;width:min(92vw,25rem);padding:2rem;border:1px solid #cad8d7;border-radius:16px;background:white}
h1 {font-size:1.5rem;line-height:1.25} label,input,button {display:block;width:100%;box-sizing:border-box}
input,button {margin-top:.45rem;padding:.7rem;border-radius:7px;font:inherit}
input {border:1px solid #9aafaf} button {background:#006c66;color:white;border:0;cursor:pointer}
[role=status] {font-size:.9rem}
@media(prefers-color-scheme:dark){body {background:#112024;color:#e3eeed}main {background:#1a2d32;border-color:#395057}}
`
const hash = text => createHash('sha256').update(text).digest('base64')
const csp = `default-src 'none'; script-src 'sha256-${hash(script)}'; style-src 'sha256-${hash(css)}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`

// All interpolated paths are derived from the validated route table, never a return URL.
export function showLogin(req, res, { title, mount, endpoint, revision }) {
  const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style></head>
<body><main><h1>${title}</h1><p>使用设备管理员的 OpenClaw Gateway 访问令牌登录。</p>
<form data-endpoint="${endpoint}" data-mount="${mount}"><label>Gateway 访问令牌<input type="password" autocomplete="off" required></label>
<button>登录</button><p role="status" aria-live="polite"></p></form></main><script>${script}</script></body></html>`
  res.writeHead(200, {
    ...noStore, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'X-Relay-Revision': String(revision),
  }).end(req.method === 'HEAD' ? undefined : page)
}
