import test from 'node:test'
import assert from 'node:assert/strict'
import { requestRegistryAddresses } from '../packages/core/store-http.mjs'

const addresses = [
  { address: '2001:db8::1', family: 6 },
  { address: '192.0.2.1', family: 4 },
]

function controlledConnections() {
  const started = addresses.map(() => Promise.withResolvers())
  const order = []
  return {
    order,
    started: started.map(attempt => attempt.promise),
    connect(address, signal) {
      const index = addresses.findIndex(item => item.address === address.address && item.family === address.family)
      assert.notEqual(index, -1)
      order.push(index)
      const result = Promise.withResolvers()
      if (signal.aborted) result.reject(signal.reason)
      else signal.addEventListener('abort', () => result.reject(signal.reason), { once: true })
      started[index].resolve({ ...result, signal })
      return result.promise
    },
  }
}

test('a failed registry address yields to the next address in DNS order', { timeout: 2000 }, async () => {
  const { order, started, connect } = controlledConnections()
  const request = requestRegistryAddresses(addresses, connect, { intervalMs: 10 })
  const first = await started[0]
  first.reject(new Error('first address failed'))
  const second = await started[1]
  const response = new Response('catalog')
  second.resolve(response)

  assert.strictEqual(await request, response)
  assert.deepEqual(order, [0, 1])
})

test('a responsive fallback cancels the slow connection and keeps the winner linked to the parent', { timeout: 2000 }, async () => {
  const controller = new AbortController()
  const { order, started, connect } = controlledConnections()
  const request = requestRegistryAddresses(addresses, connect, { signal: controller.signal, intervalMs: 10 })
  const [slow, fast] = await Promise.all(started)
  assert.deepEqual(order, [0, 1])
  assert.equal(slow.signal.aborted, false)
  const response = new Response('catalog')
  fast.resolve(response)

  assert.strictEqual(await request, response)
  assert.equal(slow.signal.aborted, true)
  assert.equal(fast.signal.aborted, false)
  controller.abort()
  assert.equal(fast.signal.aborted, true)
})

test('a parent abort cancels a pending request before the fallback starts', { timeout: 2000 }, async () => {
  const controller = new AbortController()
  const { order, started, connect } = controlledConnections()
  const request = requestRegistryAddresses(addresses, connect, { signal: controller.signal, intervalMs: 1000 })
  const first = await started[0]
  controller.abort()

  await assert.rejects(request)
  assert.equal(first.signal.aborted, true)
  assert.deepEqual(order, [0])
})
