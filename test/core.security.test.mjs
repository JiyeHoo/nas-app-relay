import test from 'node:test'
import assert from 'node:assert/strict'
import { deploymentsByHost, originAllowed, safeRequestPath, signSession, verifySession } from '../packages/core/security.mjs'
import { redactSecret } from '../packages/core/redact.mjs'

test('raw request paths reject ambiguous encodings, traversal, credentials and invalid UTF-8', () => {
  for (const raw of ['//host/foo', '/../x', '/a/./b', '/a/..', '/%2E', '/a%2fb', '/%5C', '/%252f',
    '/\\foo', '/x?%74oken=secret', '/?TOKEN=q', '/%00', '/%0d', '/%', '/a#other', 'http://elsewhere/']) {
    assert.equal(safeRequestPath(raw), false, raw)
  }
  assert.equal(safeRequestPath('/path/%E4%B8%AD%E6%96%87?next=ok&limit=20'), true)
})

test('host, exact origins and observed portless aliases resolve to a single channel', () => {
  const channels = { lan: { origin: 'https://nas.test:8080', portlessHost: 'nas.test' },
    mobile: { origin: 'http://127.0.0.1:5050', portlessHost: '127.0.0.1' } }
  const hosts = deploymentsByHost(channels)
  assert.equal(hosts.get('nas.test'), hosts.get('nas.test:8080'))
  assert.equal(hosts.get('nas.test:1234'), undefined)
  const lan = hosts.get('nas.test')
  assert.equal(lan.channel, 'lan')
  assert.equal(lan.secure, true)
  assert.equal(originAllowed({ method: 'PATCH', headers: {} }, lan), false)
  assert.equal(originAllowed({ method: 'POST', headers: { origin: 'https://nas.test:8080' } }, lan), true)
  for (const headers of [{ origin: 'https://nas.test' }, { origin: 'http://127.0.0.1:5050' },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'cross-site', origin: lan.origin }]) {
    assert.equal(originAllowed({ method: 'GET', headers }, lan), false)
  }
  for (const entry of [{ origin: 'https://nas.test/' }, { origin: 'https://u@nas.test' },
    { origin: 'http://else.test:8080', portlessHost: 'nas.test' }, channels.mobile]) {
    assert.throws(() => deploymentsByHost({ ...channels, lan: entry }))
  }
})

test('HMAC session is scoped, signed and expires at the specified time', () => {
  const key = 'private-key', scope = 'app:dsh'
  const token = signSession(key, scope, { now: 1000, ttl: 20 })
  assert.equal(verifySession(key, scope, token, { now: 1019 }), true)
  for (const [secret, subject, value, now] of [
    ['other', scope, token, 1010], [key, 'console', token, 1010], [key, scope, token, 999],
    [key, scope, token, 1020], [key, scope, token + '.invalid', 1000],
  ]) assert.equal(verifySession(secret, subject, value, { now }), false)
})

test('redaction covers private assignment, query, headers, structured JSON and ANSI', () => {
  for (const input of ['dsh web: http://127.0.0.1/?token=SECRET', 'Authorization: Bearer SECRET',
    'DEEPSEEK_API_KEY="SECRET"', '{"launch_token":"SECRET"}', 'Cookie: a=SECRET; b=SECRET',
    '{"token": "SECRET"}', 'X-Relay-Bridge-Secret: SECRET', 'model key sk-SECRET123456']) {
    assert.ok(!redactSecret(input).includes('SECRET'), input)
  }
})
