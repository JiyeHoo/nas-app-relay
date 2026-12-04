import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../packages/core/state-store.mjs'
import { refreshCatalog, getConsoleCatalog } from '../packages/core/store-registry.mjs'
import { validateConsoleManifest, consoleNotesUrl, consoleAssetUrl, consoleFilename } from '../packages/core/console-manifest.mjs'
import { createConsoleUpdate } from '../packages/daemon/console-update.mjs'
import { consoleUpdateDrawer, updateNotice } from '../packages/ui/js/console-update.js'

const version='3.4.0'
const artifact={format:'tar.gz',url:consoleAssetUrl(version),filename:consoleFilename(version),sha256:'a'.repeat(64),bytes:200}
const entry={version,tag:'v'+version,channel:'stable',releasedAt:'2026-12-04T00:00:00.000Z',
  minNodeVersion:'24.9.0',pluginHash:'b'.repeat(64),breaking:false,summary:'<新版>',highlights:['提示'],
  releaseNotesUrl:consoleNotesUrl(version),artifact}
const manifest={schemaVersion:1,id:'nas-app-relay',name:'迅雷 NAS 应用中心',repo:'JiyeHoo/nas-app-relay',
  channels:{stable:version},releases:[entry]}

test('plain app catalogs ignore platform releases from mirrors; official ETag checks keep the update entry',async t=>{
  const root=mkdtempSync(join(tmpdir(),'nas-console-catalog-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const store=createStore(root)
  const cache={schemaVersion:1,apps:[],platform:{console:manifest}}
  store.update(({config})=>{config.store.githubMirrorPrefix='https://download.example.com'})
  const mirror=await refreshCatalog(store,{listBuiltin:()=>[],fetchImpl:async url=>{
    assert.match(url,/^https:\/\/download\.example\.com\//)
    return Response.json(cache,{headers:{etag:'"mirror"'}})
  }})
  assert.deepEqual(mirror.templates,[])
  assert.equal(getConsoleCatalog(store).manifest,undefined)

  let previous=false
  const updater=createConsoleUpdate(store,{pending:new Set()},{fetchImpl:async (url,options)=>{
    assert.match(url,/^https:\/\/raw\.githubusercontent\.com\/JiyeHoo\/nas-app-store\//)
    if (previous) {
      assert.equal(options.headers['If-None-Match'],'"official"')
      return new Response(null,{status:304})
    }
    previous=true
    return Response.json(cache,{headers:{etag:'"official"'}})
  }})
  const info=await updater.check(true)
  assert.equal(info.candidate.version,version)
  assert.equal(info.config.autoInstall,false)
  assert.equal(info.config.checkEnabled,true)
  assert.deepEqual(updateNotice(info),['有新版 v3.4.0',''])
  assert.match(consoleUpdateDrawer({consoleUpdate:info,drawer:{id:'detail'}}),/&lt;新版&gt;/)
  assert.equal((await updater.check(true)).candidate.version,version)
  assert.throws(()=>updater.configure({autoInstall:true}),{status:400,code:'AUTO_INSTALL_DISABLED'})
  const skipped=updater.configure({skippedVersion:version})
  assert.equal(updateNotice(skipped),null)
  assert.equal(skipped.candidate.version,version)
})

test('platform index rejects moved assets, duplicate versions and older stable pointers',()=>{
  assert.deepEqual(validateConsoleManifest(manifest),manifest)
  assert.throws(()=>validateConsoleManifest({...manifest,releases:[entry,entry]}),/稳定版指针/)
  assert.throws(()=>validateConsoleManifest({...manifest,channels:{stable:'3.3.0'}}),/稳定版指针/)
  assert.throws(()=>validateConsoleManifest({...manifest,releases:[{...entry,artifact:{...artifact,url:'https://github.com/another/repo'}}]}),/发行清单/)
})
