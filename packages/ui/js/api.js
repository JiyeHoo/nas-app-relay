const base = new URL('../api/v1/', import.meta.url)
export const loginUrl = new URL('../login', import.meta.url).href

export async function activeRevision() {
  try {
    const response = await fetch(loginUrl, {method:'HEAD', cache:'no-store', credentials:'same-origin', redirect:'error'})
    const value = response.headers.get('x-relay-revision')
    return response.ok && /^[1-9]\d*$/.test(value ?? '') ? value : null
  } catch { return null }
}

export async function api(path, method = 'GET', body, signal) {
  const response = await fetch(new URL(path, base), {
    method, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 401) {
    location.replace(loginUrl)
    throw new Error('登录已过期')
  }
  const data = response.status === 204 ? {} : await response.json()
  if (!response.ok) {
    const detail = typeof data.error === 'object' ? data.error : data
    throw Object.assign(new Error(detail.message ?? '操作失败'), { ...detail, status: response.status })
  }
  return data
}

const terminal = new Set(['failed', 'succeeded', 'cancelled'])
export const finished = task => terminal.has(task.status)
export function watchTask(id, onUpdate, onError) {
  let stream, timer, stopped = false
  const path = 'tasks/' + encodeURIComponent(id)
  const close = () => { stopped = true; stream?.close(); clearTimeout(timer) }
  function update(task) {
    if (stopped) return
    if (finished(task)) close()
    onUpdate(task)
  }
  async function poll() {
    if (stopped) return
    try { update(await api(path)) }
    catch (error) { if (!stopped) onError(error) }
    if (!stopped) timer = setTimeout(poll, 2000)
  }
  if (typeof EventSource === 'function') {
    stream = new EventSource(new URL(path + '/events', base))
    const event = e => {
      try { update(JSON.parse(e.data)) }
      catch { stream.close(); clearTimeout(timer); timer = setTimeout(poll, 0) }
    }
    stream.addEventListener('snapshot', event)
    stream.addEventListener('done', event)
    stream.onerror = () => { stream.close(); if (!stopped) { clearTimeout(timer); timer = setTimeout(poll, 500) } }
  } else timer = setTimeout(poll, 0)
  return close
}
