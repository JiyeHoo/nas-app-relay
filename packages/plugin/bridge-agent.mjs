import { Agent } from 'node:http'
import { connect } from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { bridgeProof, challengePath, confirmPath, validNonce } from '../core/bridge-proof.mjs'
import { safeEqual } from '../core/security.mjs'

function unavailable() { return new Error('Relay daemon identity could not be verified') }

// These internal replies are always empty HTTP/1.1 204s. Reject extra bytes,
// ambiguous headers and connection changes before passing the socket to Node's
// normal HTTP client for the first browser request.
function exchange(socket, path, fields) {
  const authority = socket.remoteAddress === '::1' ? '[::1]' : socket.remoteAddress
  return new Promise((resolve, reject) => {
    let text = ''
    function cleanup() {
      socket.off('data', receive)
      socket.off('close', closed)
      socket.off('error', closed)
    }
    function closed() { cleanup(); reject(unavailable()) }
    function receive(chunk) {
      text += chunk.toString('latin1')
      if (text.length > 4096) return closed()
      const end = text.indexOf('\r\n\r\n')
      if (end === -1) return
      const [status, ...lines] = text.slice(0,end).split('\r\n')
      if (end + 4 !== text.length || !/^HTTP\/1\.1 204(?: [^\r\n]*)?$/.test(status)) return closed()
      const headers = new Map()
      for (const line of lines) {
        const colon = line.indexOf(':')
        if (colon <= 0) return closed()
        const key = line.slice(0,colon).toLowerCase()
        if (headers.has(key)) return closed()
        headers.set(key, line.slice(colon+1).trim())
      }
      if (headers.has('transfer-encoding') || (headers.get('content-length') ?? '0') !== '0' ||
          headers.get('connection')?.toLowerCase() === 'close') return closed()
      cleanup()
      resolve(headers)
    }
    socket.on('data',receive)
    socket.once('close',closed)
    socket.once('error',closed)
    socket.write([`GET ${path} HTTP/1.1`,`Host: ${authority}:${socket.remotePort}`, 'Connection: keep-alive',
      ...Object.entries(fields).map(([name,value])=>name + ': ' + value),'',''].join('\r\n'))
  })
}

export class BridgeAgent extends Agent {
  constructor(getKey) {
    super({ keepAlive:true,maxSockets:64,maxFreeSockets:8 })
    this.getKey = getKey
    this.pending = new Set()
  }

  // Asynchronous Agent contract: only the callback may deliver a verified socket.
  // Returning the socket synchronously would release buffered request bytes early.
  createConnection(options, callback) {
    const socket = connect({host:options.host,port:options.port})
    this.pending.add(socket)
    const deadline = setTimeout(()=>socket.destroy(unavailable()),3000).unref()
    async function verify(key) {
      await once(socket,'connect')
      const client = randomBytes(32).toString('hex')
      const reply = await exchange(socket,challengePath,{'X-Relay-Nonce':client})
      const server = reply.get('x-relay-nonce')
      if (!validNonce(server) || !safeEqual(reply.get('x-relay-proof'),bridgeProof(key,'daemon',client,server,socket,false))) throw unavailable()
      await exchange(socket,confirmPath,{'X-Relay-Proof':bridgeProof(key,'plugin',client,server,socket,false)})
    }
    const finish = error => {
      clearTimeout(deadline)
      this.pending.delete(socket)
      if (error) socket.destroy()
      callback(error, error ? undefined : socket)
    }
    let key
    try { key = this.getKey() } catch { finish(unavailable()); return }
    verify(key).then(()=>finish(null),()=>finish(unavailable()))
  }

  destroy() {
    for (const socket of this.pending) socket.destroy(unavailable())
    super.destroy()
  }
}
