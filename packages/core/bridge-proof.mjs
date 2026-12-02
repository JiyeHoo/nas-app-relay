import { createHmac } from 'node:crypto'

export const challengePath = '/_nas-relay-internal/challenge'
export const confirmPath = '/_nas-relay-internal/confirm'
export const validNonce = nonce => typeof nonce === 'string' && /^[0-9a-f]{64}$/.test(nonce)

// Each side sees the same ordered TCP endpoints. A proof obtained over another
// loopback connection is unusable, including a connection forwarding this exchange.
export function bridgeProof(key, role, clientNonce, serverNonce, socket, isServer) {
  const client = isServer ? [socket.remoteAddress, socket.remotePort] : [socket.localAddress, socket.localPort]
  const server = isServer ? [socket.localAddress, socket.localPort] : [socket.remoteAddress, socket.remotePort]
  const transcript = JSON.stringify(['nas-relay-bridge/v1', role, clientNonce, serverNonce, ...client, ...server])
  return createHmac('sha256', key).update(transcript).digest('hex')
}
