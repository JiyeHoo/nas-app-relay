import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {materializeCachedArtifact} from '../packages/core/artifact-cache.mjs'
import {createStore} from '../packages/core/state-store.mjs'
import {listTemplates} from '../packages/core/template-loader.mjs'
import {createServer} from '../packages/daemon/server.mjs'
import {createServices} from '../packages/daemon/services.mjs'
import {formatBytes} from '../packages/ui/js/storage.js'
import {importChoices} from '../packages/ui/js/access-wizard.js'
import {views} from '../packages/ui/js/views.js'

// Keep legacy-cache fixtures isolated from the machine's real shared disks.
process.env.NAS_RELAY_MOCK_MOUNTS='/dev/null'

function scratch(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(),'nas-app-store-')))
  t.after(() => rmSync(directory,{recursive:true,force:true}))
  return directory
}

function writeTemplate(directory,id,sha256,fields = {}) {
  const template = {
    schemaVersion:1, id, name:'本地应用', defaultVersion:'1.0.0',
    runtime:{adapter:'process',wrapper:'dsh-launcher'},
    versions:[{version:'1.0.0',strategies:[{type:'npm',url:'https://registry.npmjs.org/fixture/-/fixture.tgz',sha256}]}],
    ...fields,
  }
  mkdirSync(join(directory,id),{mode:0o700})
  writeFileSync(join(directory,id,'manifest.json'),JSON.stringify(template))
  return template
}

test('磁盘字节数按十进制容量切换 MB、GB、TB',() => {
  for (const [bytes,formatted] of [
    [0,'0 MB'], [256e6,'256 MB'], [999e6,'999 MB'], [1e9,'1 GB'],
    [1736e6,'1.74 GB'], [999e9,'999 GB'], [1e12,'1 TB'], [1820e9,'1.82 TB'],
  ]) assert.equal(formatBytes(bytes),formatted)
  assert.equal(formatBytes(undefined),'—')
})

test('扫描上架模板，旧模板补齐展示字段，规划应用不出现在可安装列表中',t => {
  const directory = scratch(t)
  mkdirSync(join(directory,'assets'))
  writeTemplate(directory,'z-app','a'.repeat(64),{category:'ai-workspace'})
  writeTemplate(directory,'a-app','b'.repeat(64),{
    icon:'notes',category:'notes',categoryLabel:'笔记与效率',firstUseHint:'新建笔记',highlights:['可离线使用'],
  })
  const [newer,older] = listTemplates(directory)
  assert.deepEqual([newer.id,older.id],['a-app','z-app'])
  assert.deepEqual([newer.icon,newer.firstUseHint,newer.highlights],['notes','新建笔记',['可离线使用']])
  assert.deepEqual([older.icon,older.category,older.categoryLabel,older.firstUseHint,older.highlights],
    ['custom','ai','AI 助手','',[]])
  const dsh = listTemplates().find(t => t.id === 'dsh')
  assert.equal(dsh.icon,'dsh')
  assert.equal(dsh.categoryLabel,'AI 助手')
  assert.ok(dsh.highlights.length && dsh.firstUseHint)
})

async function setup(t) {
  const root = scratch(t)
  const store = createStore(root)
  const directory = join(root,'templates')
  mkdirSync(directory)
  const bytes = Buffer.alloc(551018,0x88)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const template = writeTemplate(directory,'offline',sha256)
  const strategy = template.versions[0].strategies[0]
  const source = join(root,'下载的安装包')
  writeFileSync(source,bytes)
  const server = createServer(store,{listTemplates:() => listTemplates(directory)})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections()}))
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/artifacts/import'
  const headers = {'X-Relay-Bridge-Secret':store.key('internal-bridge'),Origin:store.config().channels.lan.origin,'Content-Type':'application/json'}
  const post = (extra = {},auth = headers) => fetch(url,{method:'POST',headers:auth,body:JSON.stringify({
    templateId:'offline',version:'1.0.0',strategy:'npm',sourcePath:source,...extra,
  })})
  const cache = join(root,'state/artifacts')
  return {root,source,cache,file:join(cache,sha256),bytes,sha256,strategy,post,template,directory}
}

test('已登录的管理员可并发或重复导入，安装器可直接消费原子发布的 0600 缓存',async t => {
  const {root,source,cache,file,bytes,sha256,strategy,post} = await setup(t)
  assert.equal((await post({},{'Content-Type':'application/json'})).status,401)
  const results = await Promise.all([post(),post()])
  for (const result of results) {
    assert.equal(result.status,200)
    assert.deepEqual(await result.json(),{ok:true,templateId:'offline',version:'1.0.0',strategy:'npm',sha256,sizeBytes:bytes.length,
      bytes:bytes.length,cachedPath:file})
  }
  assert.deepEqual(readdirSync(cache),[sha256])
  assert.deepEqual(readFileSync(file),bytes)
  assert.deepEqual(readFileSync(source),bytes)
  assert.equal(statSync(file).mode & 0o777,0o600)
  assert.equal(statSync(cache).mode & 0o777,0o700)
  const output = join(root,'stage')
  mkdirSync(output)
  assert.deepEqual(readFileSync(await materializeCachedArtifact(root,strategy,output)),bytes)
  const inode = statSync(file).ino
  assert.equal((await post({sourcePath:file})).status,200)
  assert.equal(statSync(file).ino,inode)
})

test('拒绝错误版本、未审核的摘要、篡改包和软链接，失败不改已有缓存',async t => {
  const {root,source,cache,file,sha256,bytes,post} = await setup(t)
  assert.equal((await post()).status,200)
  const bad = join(root,'bad')
  writeFileSync(bad,'incomplete')
  const symbolic = join(root,'symbolic'), parent = join(root,'alias')
  symlinkSync(source,symbolic)
  symlinkSync(root,parent)
  for (const [input,status,code] of [
    [{version:'2.0.0'},400,'INVALID_ARTIFACT_SELECTION'],
    [{strategy:'auto'},400,'INVALID_ARTIFACT_SELECTION'],
    [{sha256:'c'.repeat(64)},400,'INVALID_ARTIFACT_SELECTION'],
    [{sourcePath:bad},422,'ARTIFACT_MISMATCH'],
    [{sourcePath:symbolic},400,'INVALID_SOURCE_PATH'],
    [{sourcePath:join(parent,'下载的安装包')},400,'INVALID_SOURCE_PATH'],
    [{sourcePath:'download/file'},400,'INVALID_SOURCE_PATH'],
    [{sourcePath:root},400,'INVALID_SOURCE_FILE'],
  ]) {
    const response = await post(input)
    assert.equal(response.status,status)
    assert.equal((await response.json()).code,code)
  }
  assert.deepEqual(readFileSync(file),bytes)
  assert.deepEqual(readdirSync(cache),[sha256])
  rmSync(cache,{recursive:true})
  symlinkSync(root,cache)
  assert.equal((await post()).status,409)
  assert.ok(!readdirSync(root).includes(sha256))
})

test('离线包按清单区分同版本的多种架构，兼容未指定摘要的客户端',async t => {
  const {template,directory,cache,source,sha256,root,post} = await setup(t)
  const extra = join(root,'另一个官方 wheel')
  const bytes = Buffer.from('second verified build')
  const second = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(extra,bytes)
  const common = {type:'python-wheel',platform:['linux'],url:'https://files.pythonhosted.org/fixture.whl'}
  template.versions[0].strategies = [{...common,arch:['x64'],sha256},{...common,arch:['arm64'],sha256:second}]
  writeFileSync(join(directory,template.id,'manifest.json'),JSON.stringify(template))
  const arm = importChoices([template],{platform:'linux',arch:'arm64'})
  assert.deepEqual(arm.map(c=>c.sha256),[second])
  assert.match(arm[0].label,/ARM64 wheel/)
  assert.match(importChoices([template],{platform:'linux',arch:'x64'})[0].label,/x64 wheel/)
  assert.equal(importChoices([template],{platform:'darwin',arch:'arm64'}).length,0)
  for (const input of [{sha256:second},{}]) {
    const result = await post({strategy:common.type,sourcePath:extra,...input})
    assert.equal(result.status,200)
    assert.equal((await result.json()).sha256,second)
  }
  assert.deepEqual(readFileSync(join(cache,second)),bytes)
  assert.equal((await post({strategy:common.type,sourcePath:source,sha256:second})).status,422)
  assert.deepEqual(readdirSync(cache),[second])
})

test('未知启动器的模板可在商店关联现有服务，安装请求在创建任务前被拒绝',async t => {
  const root = scratch(t), directory = join(root,'templates')
  mkdirSync(directory)
  writeTemplate(directory,'other','a'.repeat(64),{runtime:{adapter:'process',wrapper:'unavailable'}})
  const templates = listTemplates(directory)
  assert.equal(templates[0].compatible,false)
  assert.deepEqual(importChoices(templates),[])
  const html = views.library({templates,doctor:{arch:process.arch,platform:process.platform}})
  assert.match(html,/先手动接入已有服务/)
  assert.doesNotMatch(html,/data-action="install" data-id="other"/)
  const services = createServices(createStore(root),{listTemplates:()=>templates,supervisor:{close(){}},installer:{}})
  t.after(()=>services.close())
  await assert.rejects(services.handle({req:{method:'POST'},pathname:'/templates/other/install',body:{}}),
    {status:400,code:'UNSUPPORTED_TEMPLATE'})
  assert.deepEqual(services.runner.list(),[])
})
