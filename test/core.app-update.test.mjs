import test from 'node:test'
import assert from 'node:assert/strict'
import { findStoreUpdate } from '../packages/core/app-update.mjs'

const device = { arch: 'arm64', platform: 'linux' }
const app = {
  id: 'family-files', templateId: 'filebrowser', managementMode: 'managed',
  currentVersion: '2.9.0', runtime: { wrapper: 'generic-process' },
}
const release = (version, strategy = {}) => ({ version, strategies: [strategy] })
const fixture = versions => ({
  id: app.templateId, runtime: app.runtime, compatible: true, defaultVersion: '2.9.0', versions,
})

test('offers the highest strictly newer stable release available for the device', () => {
  const template = fixture([
    release('3.0.0-rc.3'), release('2.11.0', { arch: ['arm64'] }),
    release('2.12.0', { arch: ['x64'] }), release('2.13.0', { platform: ['darwin'] }),
    release('2.10.0'), release('2.9.0'), release('2.8.0'),
  ])
  assert.deepEqual(findStoreUpdate(app, template, device), { version: '2.11.0' })
  assert.equal(findStoreUpdate({ ...app, currentVersion: '2.11.0' }, template, device), undefined)
})

test('compares numeric prerelease identifiers and prefers stable of the same version', () => {
  const preview = { ...app, currentVersion: '3.0.0-rc.2' }
  const template = fixture([release('3.0.0-rc.10'), release('3.0.0-rc.9'), release('2.15.0')])
  assert.deepEqual(findStoreUpdate(preview, template, device), { version: '3.0.0-rc.10' })
  template.versions.push(release('3.0.0'))
  assert.deepEqual(findStoreUpdate(preview, template, device), { version: '3.0.0' })
})

test('ignores external apps, unrelated templates, and incompatible runtime wrappers', () => {
  const template = fixture([release('2.10.0')])
  for (const managementMode of ['external-readonly', 'relay-only'])
    assert.equal(findStoreUpdate({ ...app, managementMode }, template, device), undefined)
  assert.equal(findStoreUpdate(app, { ...template, id: 'another-app' }, device), undefined)
  assert.equal(findStoreUpdate(app, { ...template, compatible: false }, device), undefined)
  assert.equal(findStoreUpdate({ ...app, runtime: { wrapper: 'dsh-launcher' } }, template, device), undefined)
  assert.equal(findStoreUpdate({ ...app, currentVersion: 'external' }, template, device), undefined)
})
