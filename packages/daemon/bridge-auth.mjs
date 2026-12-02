import { randomBytes } from 'node:crypto'
import { bridgeProof, challengePath, confirmPath, validNonce } from '../core/bridge-proof.mjs'
import { safeEqual } from '../core/security.mjs'

export function bridgeAuth(key) {
  const pending = new WeakMap()
  const authenticated = new WeakSet()

  function handshake(req, res) {
    if (req.url !== challengePath && req.url !== confirmPath) return false
    const socket = req.socket
    const host = socket.localAddress === '::1' ? '[::1]' : socket.localAddress
    if (req.method !== 'GET' || req.headers.host !== host + ':' + socket.localPort ||
        req.headers.origin !== undefined || req.headers.cookie !== undefined ||
        req.headers['transfer-encoding'] !== undefined || (req.headers['content-length'] ?? '0') !== '0') {
      res.writeHead(403, { Connection: 'close' }).end()
      return true
    }
    if (req.url === challengePath) {
      const client = req.headers['x-relay-nonce']
      if (!validNonce(client)) {
        res.writeHead(400, { Connection: 'close' }).end()
        return true
      }
      const server = randomBytes(32).toString('hex')
      pending.set(socket, {client, server})
      res.writeHead(204, {
        'X-Relay-Nonce': server,
        'X-Relay-Proof': bridgeProof(key, 'daemon', client, server, socket, true),
      }).end()
    } else {
      const saved = pending.get(socket)
      pending.delete(socket)
      if (!saved || !safeEqual(req.headers['x-relay-proof'], bridgeProof(key, 'plugin', saved.client, saved.server, socket, true))) {
        res.writeHead(403, { Connection: 'close' }).end()
      } else {
        authenticated.add(socket)
        res.writeHead(204).end()
      }
    }
    return true
  }

  return { handshake, authorized: req => authenticated.has(req.socket) || safeEqual(req.headers['x-relay-bridge-secret'], key) }
}
