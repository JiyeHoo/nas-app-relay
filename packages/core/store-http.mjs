import { lookup } from 'node:dns'
import { get } from 'node:https'
import { BlockList } from 'node:net'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { assertTrustedHop } from './store-urls.mjs'
export { mirrorUrl } from './store-urls.mjs'

const blocked = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(network, bits)
for (const [network, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blocked.addSubnet(network, bits, 'ipv6')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

function publicLookup(hostname, options, callback) {
  lookup(hostname, { all: true, order: 'verbatim' }, (error, addresses) => {
    if (error) return callback(error)
    if (!addresses.length || addresses.some(({ address, family }) => family === 4
      ? blocked.check(address)
      : !globalV6.check(address, 'ipv6') || blocked.check(address, 'ipv6'))) {
      return callback(new Error('商店与制品域名解析到了非公网地址'))
    }
    // Return only these checked addresses to this TLS connection. A separate
    // DNS preflight would let the connection resolve a second set of addresses.
    const matching = options.family ? addresses.filter(({ family }) => family === options.family) : addresses
    if (!matching.length) return callback(new Error('商店与制品域名没有可连接的公网地址'))
    if (options.all) callback(null, matching)
    else callback(null, matching[0].address, matching[0].family)
  })
}

function directGet(url, { headers, signal, lookup = publicLookup }) {
  return new Promise((resolve, reject) => {
    const req = get(url, { lookup, headers, signal, agent: false, maxHeaderSize: 16 * 1024 }, response => {
      const status = response.statusCode
      resolve({
        status, ok: status >= 200 && status < 300,
        headers: { get: name => response.headers[name.toLowerCase()] ?? null },
        body: Readable.toWeb(response),
      })
    })
    req.once('error', reject)
    req.once('upgrade', (_response, socket) => {
      socket.destroy()
      reject(new Error('商店与制品下载不支持升级连接'))
    })
  })
}

export async function requestRegistryAddresses(addresses, connect, { signal, intervalMs = 350 } = {}) {
  signal?.throwIfAborted()
  const controllers = addresses.map(() => new AbortController())
  let winner
  try {
    const attempts = addresses.map(async (address, index) => {
      const controller = controllers[index]
      const connectionSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      if (index) await delay(intervalMs * index, undefined, { signal: connectionSignal })
      connectionSignal.throwIfAborted()
      return { response: await connect(address, connectionSignal), controller }
    })
    const { response, controller } = await Promise.any(attempts)
    winner = controller
    return response
  } catch (error) {
    signal?.throwIfAborted()
    throw error.errors?.[0] ?? error
  } finally {
    for (const controller of controllers) if (controller !== winner) controller.abort()
  }
}

async function registryGet(url, { headers, signal }) {
  signal?.throwIfAborted()
  let aborted
  const addresses = await new Promise((resolve, reject) => {
    aborted = () => reject(signal.reason)
    signal?.addEventListener('abort', aborted, { once: true })
    publicLookup(url.hostname, { all: true }, (error, result) => error ? reject(error) : resolve(result))
  }).finally(() => signal?.removeEventListener('abort', aborted))
  // A GitHub address can accept TCP without finishing TLS. Keep the hostname
  // for SNI and certificate checks, and stagger connections to checked IPs.
  return requestRegistryAddresses(addresses.slice(0, 8), (address, connectionSignal) => directGet(url, {
    headers,
    signal: connectionSignal,
    lookup: (_host, options, callback) => {
      if (options.all) callback(null, [address])
      else callback(null, address.address, address.family)
    },
  }), { signal })
}

const redirects = new Set([301, 302, 303, 307, 308])

export async function fetchTrusted(value, { fetchImpl, mirrorPrefix = '', headers, signal, allowRegistry = false } = {}) {
  const policy = { mirrorPrefix, allowRegistry }
  let url = assertTrustedHop(value, policy)
  for (let hops = 0; ; hops++) {
    signal?.throwIfAborted()
    const request = allowRegistry ? registryGet : directGet
    const response = fetchImpl ? await fetchImpl(url.href, { headers, signal, redirect: 'manual' })
      : await request(url, { headers, signal })
    if (!redirects.has(response.status)) return response
    const location = response.headers?.get('location')
    await response.body?.cancel().catch(() => {})
    if (hops === 5 || !location) throw new Error('下载跳转次数过多或缺少有效目标')
    if (/[\s\\]/.test(location)) throw new Error('下载跳转缺少有效目标')
    const next = assertTrustedHop(new URL(location, url).href, policy)
    if (next.origin !== url.origin) headers = undefined
    url = next
  }
}
