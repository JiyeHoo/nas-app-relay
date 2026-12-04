import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import fs, {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createStore} from '../packages/core/state-store.mjs'
import {createServer} from '../packages/daemon/server.mjs'
import {createServices} from '../packages/daemon/services.mjs'
import {createInstaller} from '../packages/core/installer.mjs'
import {createSupervisor} from '../packages/core/runtime/process-supervisor.mjs'
import {dataSelection,openWorkspace,prepareWorkspace,purgeWorkspace,removePrivateAppChild,setDefaultStorage,storageStatus} from '../packages/core/storage.mjs'
import {grantWorkspace,enrollExistingGrants,pinRuntimeWorkspace} from '../packages/core/granted-workspace.mjs'
import {importArtifact,materializeCachedArtifact} from '../packages/core/artifact-cache.mjs'
import {writeJson} from '../packages/core/atomic-fs.mjs'
import {switchWorkspace} from '../packages/core/workspace-copy.mjs'

function env(t,key,value) {
  const before=process.env[key]; process.env[key]=value
  t.after(()=>{if (before===undefined) delete process.env[key]; else process.env[key]=before})
}
function fixture(t) {
  const base=realpathSync(mkdtempSync(join(tmpdir(),'relay dual disk ')))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const sys=join(base,'system'),hdd=join(base,'NAS share'),nested=join(hdd,'work'),alias=join(base,'alias'),hidden=join(base,'.config/openclaw')
  for (const p of [sys,hdd,nested,alias,hidden]) mkdirSync(p,{recursive:true})
  const mounts=join(base,'mounts')
  const esc=p=>p.replaceAll(' ','\\040')
  const systemRows=['overlay / overlay rw 0 0','/dev/mmc '+esc(sys)+' ext4 rw 0 0','/dev/mmc '+esc(alias)+' ext4 rw 0 0','/dev/leak '+esc(hidden)+' ext4 rw 0 0']
  const attached=[...systemRows,'nas '+esc(hdd)+' fuse rw 0 0','nas '+esc(nested)+' fuse rw 0 0']
  const attach=(on=true)=>writeFileSync(mounts,(on?attached:systemRows).join('\n')+'\n')
  attach()
  env(t,'NAS_RELAY_MOCK_MOUNTS',mounts)
  env(t,'NAS_RELAY_DATA_MOUNTS',[hdd,nested].join(','))
  const store=createStore(join(sys,'console'))
  return {base,sys,hdd,nested,alias,hidden,store,attach,mounts}
}

async function httpFixture(t,store,services={}) {
  const server=createServer(store,services)
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}))
  const base='http://127.0.0.1:'+server.address().port+'/api/v1'
  const headers={'X-Relay-Bridge-Secret':store.key('internal-bridge'),Origin:store.config().channels.lan.origin,'Content-Type':'application/json'}
  return async(path,method='GET',body)=>{
    const res=await fetch(base+path,{method,headers,body:body && JSON.stringify(body)})
    const data=res.headers.get('content-type')?.startsWith('text/event-stream') ? await res.text() : await res.json()
    return {status:res.status,data}
  }
}

test('识别系统私有卷和共享 FUSE 子挂载，安全浏览、建目录与切换默认位置',async t=>{
  const {store,hdd,nested,alias,hidden,sys}=fixture(t)
  const api=await httpFixture(t,store)
  const {data}=await api('/system/storage')
  assert.deepEqual(data.volumes.map(v=>v.mountPoint),[sys,hdd,nested])
  assert.equal(data.defaultDataRoot,join(hdd,'NAS应用数据'))
  assert.equal(data.volumes.find(v=>v.isDefault).mountPoint,hdd)
  const base='/system/storage/browse?path='
  assert.deepEqual((await api(base+encodeURIComponent(hdd))).data,{path:hdd,parent:null,dirs:[{name:'work',path:nested}]})
  assert.equal((await api('/system/storage/mkdir','POST',{path:nested,name:'文档'})).status,200)
  const selected=join(nested,'文档')
  assert.equal((await api('/system/storage','PATCH',{defaultDataRoot:selected})).data.defaultDataRoot,selected)
  assert.equal(storageStatus(createStore(store.root)).defaultDataRoot,selected)
  symlinkSync(sys,join(nested,'escape'))
  for (const path of ['/etc',alias,hidden,join(nested,'escape'),nested+'/../private',store.paths.secrets])
    assert.equal((await api(base+encodeURIComponent(path))).status,400)
  assert.equal((await api('/system/storage/mkdir','POST',{path:nested,name:'../escape'})).status,400)
  assert.deepEqual((await api(base+encodeURIComponent(store.paths.apps))).data.dirs,[])
})

test('仍登记但已断开的 FUSE 挂载保留盘符身份，容量未知且拒绝写入',t=>{
  const {store,hdd,nested}=fixture(t)
  const before=storageStatus(store)
  const statfs=fs.statfsSync
  const mock=t.mock.method(fs,'statfsSync',path=>{
    if (path===hdd || path===nested) throw Object.assign(new Error('Transport endpoint is not connected'),{code:'ENOTCONN'})
    return statfs(path)
  })
  syncBuiltinESMExports()
  try {
    const offline=storageStatus(store)
    assert.equal(offline.defaultVolumeId,before.defaultVolumeId)
    assert.equal(offline.defaultAvailable,false)
    const volume=offline.volumes.find(v=>v.isDefault)
    assert.equal(volume.unavailable,true)
    assert.equal(volume.freeBytes,null)
    assert.equal(volume.writable,false)
    assert.throws(()=>dataSelection(store,hdd),{code:'VOLUME_UNAVAILABLE'})
  } finally {mock.mock.restore();syncBuiltinESMExports()}
  assert.equal(storageStatus(store).defaultAvailable,true)
})

test('托管 FUSE 工作区凭原目录标记跨重挂载恢复，删除仍校验原 inode',t=>{
  const {store,hdd}=fixture(t)
  const id='fixture', template={id,defaultDataSubdir:'Fixture'}
  const runtime=prepareWorkspace(store,template,id,dataSelection(store,hdd))
  const app={id,runtime}
  const first=pinRuntimeWorkspace(store,app)
  const marker=join(runtime.workspaceDir,first.marker)
  first.close()
  const fstat=fs.fstatSync
  const mock=t.mock.method(fs,'fstatSync',(fd,options)=>{
    const stat=fstat(fd,options)
    if (String(stat.ino)===runtime.workspaceStorage.inode && options?.bigint) stat.ino+=1n
    return stat
  })
  syncBuiltinESMExports()
  try {
    pinRuntimeWorkspace(store,app).close()
    assert.throws(()=>purgeWorkspace(store,id,runtime.workspaceStorage),{code:'VOLUME_UNAVAILABLE'})
    assert.ok(existsSync(runtime.workspaceDir))
    rmSync(marker)
    assert.throws(()=>pinRuntimeWorkspace(store,app),{code:'VOLUME_UNAVAILABLE'})
  } finally {mock.mock.restore();syncBuiltinESMExports()}
})

test('HDD 缓存接受共享文件权限、旧缓存仍可读取，掉盘和损坏不回写私有卷',async t=>{
  const {store,hdd,base,attach}=fixture(t)
  const bytes=Buffer.from('reviewed package'),sha256=createHash('sha256').update(bytes).digest('hex')
  const strategy={type:'npm',sha256,url:'https://registry.npmjs.org/fixture/-/fixture.tgz'}
  const templates=[{id:'fixture',versions:[{version:'1.0.0',strategies:[strategy]}]}]
  const source=join(base,'original');writeFileSync(source,bytes)
  const api=await httpFixture(t,store,{listTemplates:()=>templates})
  const body={templateId:'fixture',version:'1.0.0',strategy:'npm',sourcePath:source}
  const result=await api('/artifacts/import','POST',body)
  assert.equal(result.status,200)
  const file=join(hdd,'NAS应用数据/_cache',sha256)
  assert.equal(result.data.cachedPath,file);assert.equal(result.data.bytes,bytes.length)
  chmodSync(file,0o644)
  const out=join(base,'out');mkdirSync(out)
  const materialize=()=>materializeCachedArtifact(store.root,strategy,out)
  assert.deepEqual(readFileSync(await materialize()),bytes);rmSync(join(out,'fixture.tgz'))
  const legacy=join(store.paths.state,'artifacts')
  assert.equal(existsSync(legacy),false)
  mkdirSync(legacy,{mode:0o700});writeFileSync(join(legacy,sha256),bytes,{mode:0o600})
  writeFileSync(file,'corrupt')
  await assert.rejects(materialize(),{code:'INVALID_ARTIFACT_CACHE'})
  rmSync(file);assert.deepEqual(readFileSync(await materialize()),bytes)
  attach(false)
  assert.equal(storageStatus(store).defaultAvailable,false)
  const failed=await api('/artifacts/import','POST',body)
  assert.equal(failed.status,409);assert.equal(existsSync(file),false)
  assert.deepEqual(readFileSync(join(legacy,sha256)),bytes)
  rmSync(join(out,'fixture.tgz'))
  assert.deepEqual(readFileSync(await materialize()),bytes)
  rmSync(join(out,'fixture.tgz'));rmSync(join(legacy,sha256))
  await assert.rejects(materialize(),{code:'VOLUME_UNAVAILABLE'})
  assert.throws(()=>dataSelection(store),{code:'VOLUME_UNAVAILABLE'})
})

test('卸载只删除本实例创建的数据目录，保留挂载根、其他共享目录和旧数据',t=>{
  const {store,hdd}=fixture(t)
  const template={id:'dsh',defaultDataSubdir:'DeepSeek-Harness'}
  const preexisting=join(hdd,'DeepSeek-Harness')
  mkdirSync(preexisting);writeFileSync(join(preexisting,'keep'),'keep')
  const selected=dataSelection(store,hdd)
  const {workspaceDir,workspaceStorage}=prepareWorkspace(store,template,'dsh',selected)
  assert.notEqual(workspaceDir,preexisting)
  writeFileSync(join(workspaceDir,'mine'),'data')
  symlinkSync(preexisting,join(workspaceDir,'linked'))
  assert.throws(()=>setDefaultStorage(store,workspaceDir),{code:'WORKSPACE_AS_ROOT'})
  assert.throws(()=>purgeWorkspace(store,'dsh',{...workspaceStorage,path:hdd}))
  assert.throws(()=>purgeWorkspace(store,'dsh',{...workspaceStorage,path:preexisting}))
  purgeWorkspace(store,'dsh',workspaceStorage)
  assert.equal(existsSync(workspaceDir),false);assert.equal(readFileSync(join(preexisting,'keep'),'utf8'),'keep')
})

test('托管应用在双盘间复制和恢复工作区；拒绝外部应用，失败后从旧目录重启',async t=>{
  const {store,hdd,base,attach}=fixture(t)
  const template={id:'dsh',defaultDataSubdir:'DeepSeek-Harness'}
  const appDir=join(store.paths.apps,'dsh')
  mkdirSync(appDir,{mode:0o700})
  const old=prepareWorkspace(store,template,'dsh',dataSelection(store,store.paths.apps))
  const homeDir=join(appDir,'home');mkdirSync(homeDir);writeFileSync(join(homeDir,'private-token'),'secret')
  mkdirSync(join(old.workspaceDir,'docs'));writeFileSync(join(old.workspaceDir,'docs/hello'),'first')
  const app={id:'dsh',name:'DSH',templateId:'dsh',createdAt:'fixture',managementMode:'managed',desiredState:'running',
    runtime:{...old,homeDir,bindHost:'127.0.0.1',port:44445,launchTokenFile:join(appDir,'run/dsh-launch.token')},
    routing:{slug:'dsh',mountPath:'/openclaw/apps/dsh',authMode:'dsh-token-exchange',stripPrefix:true,websocketPaths:[],enabledChannels:{lan:true,mobile:false}}}
  store.update(({apps})=>apps.push(app))
  const calls=[];let reject
  const supervisor={async stop(){calls.push('stop')},async start(next){calls.push(next.runtime.workspaceDir);if(reject && next.runtime.workspaceDir.startsWith(reject)) throw Error('模拟启动失败')},close(){}}
  const services=createServices(store,{installer:{},supervisor,listTemplates:()=>[template]})
  t.after(()=>services.close())
  const api=await httpFixture(t,store,services)
  const move=(dataRoot,confirmRestart=true)=>api('/apps/dsh/storage','PATCH',{dataRoot,confirmRestart})
  assert.equal((await move(hdd,false)).data.code,'RESTART_REQUIRED')
  const moved=await move(hdd);assert.equal(moved.status,200)
  const dest=moved.data.app.runtime.workspaceDir
  const pinned=pinRuntimeWorkspace(store,moved.data.app)
  const marker=pinned.marker
  pinned.close()
  assert.equal(moved.data.operation,'copied')
  assert.equal(readFileSync(join(dest,'docs/hello'),'utf8'),'first')
  assert.equal(readFileSync(join(old.workspaceDir,'docs/hello'),'utf8'),'first')
  assert.equal(existsSync(join(dest,'private-token')),false)
  writeFileSync(join(dest,'docs/hello'),'new')
  assert.equal((await move(store.paths.apps)).data.operation,'restored')
  assert.equal((await move(hdd)).data.operation,'restored')
  assert.equal(readFileSync(join(dest,'docs/hello'),'utf8'),'new')
  const bad=join(hdd,'target')
  symlinkSync(homeDir,join(dest,'link'))
  const failure=await move(bad);assert.equal(failure.status,409)
  assert.equal(store.apps()[0].runtime.workspaceDir,dest);assert.equal(calls.at(-1),dest)
  rmSync(join(dest,'link'))
  reject=bad
  assert.equal((await move(bad)).status,409);assert.equal(calls.at(-1),dest)
  reject=null
  writeFileSync(join(dest,'new-after-rollback'),'new')
  const retry=await move(bad)
  assert.equal(retry.data.code,'WORKSPACE_TARGET_CONFLICT')
  assert.equal(readdirSync(join(bad,'DeepSeek-Harness')).includes(marker),false)
  assert.equal(store.apps()[0].runtime.workspaceDir,dest)
  assert.equal(readFileSync(join(dest,'docs/hello'),'utf8'),'new')
  attach(false)
  assert.throws(()=>openWorkspace(store.root,store.apps()[0].runtime.workspaceStorage),{code:'VOLUME_UNAVAILABLE'})
  assert.equal(readdirSync(base).includes('_cache'),false)
  store.update(({apps})=>{apps[0].managementMode='external-readonly'})
  assert.equal((await move(store.paths.apps)).data.code,'EXTERNAL_PROCESS')
})

test('手工授权及旧托管工作区绑定卷身份，掉盘后拒绝底层同名目录，保留普通本机授权',t=>{
  const {store,hdd,base,attach}=fixture(t)
  const source=join(hdd,'granted');mkdirSync(source)
  const app={id:'manual',name:'manual',managementMode:'managed',createdAt:'original',
    runtime:{bindHost:'127.0.0.1',port:41783,workspaceDir:source,launchTokenFile:join(store.root,'private-token')},
    routing:{slug:'manual',mountPath:'/openclaw/apps/manual',authMode:'dsh-token-exchange',stripPrefix:true,websocketPaths:[],enabledChannels:{lan:true,mobile:false}}}
  store.update(({apps})=>apps.push(app))
  attach(false)
  assert.throws(()=>grantWorkspace(store,source),{code:'VOLUME_UNAVAILABLE'})
  enrollExistingGrants(store);assert.equal(store.apps()[0].runtime.workspaceGrant,undefined)
  attach()
  enrollExistingGrants(store)
  const saved=store.apps()[0]
  assert.ok(saved.runtime.workspaceGrant);assert.equal(saved.runtime.workspaceStorage,undefined)
  pinRuntimeWorkspace(store,saved).close()
  assert.throws(()=>purgeWorkspace(store,'manual',saved.runtime.workspaceGrant))
  attach(false)
  assert.throws(()=>pinRuntimeWorkspace(store,saved),{code:'VOLUME_UNAVAILABLE'})
  const ordinary=join(base,'ordinary-local');mkdirSync(ordinary)
  assert.equal(grantWorkspace(store,ordinary).path,ordinary)
  assert.ok(existsSync(source))
})

test('嵌套绑定目录禁止递归清理，未完成的卸载收据阻止同 ID 重装',async t=>{
  const {store,mounts}=fixture(t)
  const appDir=join(store.paths.apps,'retry')
  const nested=join(appDir,'workspace','bind')
  mkdirSync(nested,{recursive:true,mode:0o700})
  writeFileSync(join(nested,'user-file'),'keep')
  writeFileSync(mounts,'fuse '+nested.replaceAll(' ','\\040')+' fuse rw 0 0\n',{flag:'a'})
  assert.throws(()=>removePrivateAppChild(appDir,'workspace'),{code:'NESTED_MOUNT'})
  const receipt=join(appDir,'.relay-operation.json')
  writeJson(receipt,{operation:'uninstall',instanceCreatedAt:'old',purge:true})
  const installer=createInstaller(store,{})
  await assert.rejects(installer.execute('install','retry',{templateId:'dsh'}),/卸载清理尚未完成/)
  assert.equal(JSON.parse(readFileSync(receipt)).operation,'uninstall')
  assert.equal(readFileSync(join(nested,'user-file'),'utf8'),'keep')
})

test('HDD 安装使用实际启动器和独立工作区，卸载保留数据或定向清理',async t=>{
  const {store,hdd}=fixture(t)
  const privateDir=join(store.paths.apps,'hdd-qa')
  const supervisor=createSupervisor(store)
  t.after(()=>supervisor.close())
  const command=readFileSync(new URL('./fixtures/fake-dsh.txt',import.meta.url),'utf8')
  const installer=createInstaller(store,supervisor,{installPackage:async({staging,release})=>{
    const bin=join(staging,'node_modules/.bin');mkdirSync(bin,{recursive:true,mode:0o700})
    writeFileSync(join(bin,'dsh'),command.replace('__VERSION__',release.version),{mode:0o700})
  }})
  const app=await installer.execute('install','hdd-qa',{dataRoot:hdd,templateId:'dsh'})
  assert.ok(app.runtime.workspaceDir.startsWith(hdd+'/'))
  assert.equal(app.runtime.homeDir,join(privateDir,'home'))
  assert.equal(app.runtime.launchTokenFile,join(privateDir,'run/dsh-launch.token'))
  writeFileSync(join(app.runtime.workspaceDir,'保留'),'data')
  await installer.execute('uninstall','hdd-qa')
  const again=await installer.execute('install','hdd-qa',{dataRoot:hdd,templateId:'dsh'})
  assert.equal(again.runtime.workspaceDir,app.runtime.workspaceDir)
  assert.equal(readFileSync(join(again.runtime.workspaceDir,'保留'),'utf8'),'data')
  await installer.execute('uninstall','hdd-qa',{purgeData:true,confirmAppName:again.name})
  assert.equal(existsSync(app.runtime.workspaceDir),false);assert.ok(existsSync(hdd))
})

test('后台迁移可离开页面、从原实例重试，保留停止状态和重启后已提交的结果',async t=>{
  const {store,hdd}=fixture(t)
  const template={id:'dsh',defaultDataSubdir:'DeepSeek-Harness'}
  const appDir=join(store.paths.apps,'dsh')
  mkdirSync(appDir,{mode:0o700})
  const source=prepareWorkspace(store,template,'dsh',dataSelection(store,store.paths.apps))
  const app={id:'dsh',name:'DSH',templateId:'dsh',createdAt:'original',managementMode:'managed',desiredState:'stopped',
    runtime:{...source,bindHost:'127.0.0.1',port:44445,launchTokenFile:join(appDir,'run/dsh-launch.token')},
    routing:{slug:'dsh',mountPath:'/openclaw/apps/dsh',authMode:'dsh-token-exchange',stripPrefix:true,websocketPaths:[],enabledChannels:{lan:true,mobile:false}}}
  store.update(({apps})=>apps.push(app))
  writeFileSync(join(source.workspaceDir,'photo'),'original data')
  let starts=0,stops=0,release
  const gate=new Promise(resolve=>{release=resolve})
  const supervisor={async stop(){stops++},async start(){starts++;await gate},close(){}}
  const services=createServices(store,{installer:{},supervisor,listTemplates:()=>[template]})
  t.after(()=>{release();return services.close()})
  const controller=new AbortController(), reason=new Error('取消迁移')
  let staged=false, committed=false
  const context={signal:controller.signal,beginCommit(){committed=true}}
  await assert.rejects(switchWorkspace(store,supervisor,template,app,hdd,false,phase=>{
    if (phase==='copy') setImmediate(()=>{
      staged=readdirSync(hdd).some(name=>name.startsWith('.nas-workspace-'))
      controller.abort(reason)
    })
  },undefined,context),error=>error===reason)
  assert.equal(staged,true)
  assert.equal(committed,false)
  assert.ok(!readdirSync(hdd).some(name=>name.startsWith('.nas-workspace-')))
  assert.ok(!readdirSync(appDir).some(name=>name.startsWith('.copy-')))
  assert.equal(store.apps()[0].runtime.workspaceDir,source.workspaceDir)
  assert.equal(readFileSync(join(source.workspaceDir,'photo'),'utf8'),'original data')
  symlinkSync(appDir,join(source.workspaceDir,'link'))
  const api=await httpFixture(t,store,services)
  const move=(dataRoot,confirmRestart=false)=>api('/apps/dsh/storage','PATCH',{dataRoot,confirmRestart,background:true})
  const first=await move(hdd)
  assert.equal(first.status,202)
  const taskId=first.data.taskId, taskPath='/tasks/'+taskId
  await Promise.all(services.runner.pending)
  assert.equal((await api(taskPath)).data.stage,'copy')
  assert.equal((await api(taskPath)).data.status,'failed')
  store.update(({apps})=>{apps[0].createdAt='replacement'})
  assert.equal((await api(taskPath+'/retry','POST',{})).data.code,'INSTANCE_CHANGED')
  store.update(({apps})=>{apps[0].createdAt='original'})
  rmSync(join(source.workspaceDir,'link'))
  assert.equal((await api(taskPath+'/retry','POST',{})).data.taskId,taskId)
  await Promise.all(services.runner.pending)
  const result=(await api(taskPath)).data
  assert.deepEqual(result.stages.map(s=>[s.id,s.status]),['check','copy','restore','confirm'].map(id=>[id,'succeeded']))
  assert.equal(result.attempts,2)
  assert.equal(stops,0);assert.equal(starts,0)
  assert.equal(readFileSync(join(store.apps()[0].runtime.workspaceDir,'photo'),'utf8'),'original data')
  assert.match((await api(taskPath+'/events')).data,/event: done/)
  assert.ok((await api('/tasks')).data.tasks.some(task=>task.id===taskId && task.operation==='migrate'))

  const persisted=services.runner.read(taskId)
  persisted.status='running';persisted.stages.at(-1).status='running'
  writeJson(services.runner.path(taskId),persisted)
  services.runner.recover()
  assert.equal((await api(taskPath)).data.status,'succeeded')
  store.update(({apps})=>{apps[0].desiredState='running'})
  assert.equal((await move(store.paths.apps)).data.code,'RESTART_REQUIRED')
  const returning=await move(store.paths.apps,true)
  try {
    assert.equal(returning.status,202)
    const busy=await move(store.paths.apps,true)
    assert.equal(busy.status,409);assert.equal(busy.data.taskId,returning.data.taskId)
  } finally {release()}
  await Promise.all(services.runner.pending)
  assert.equal((await api('/tasks/'+returning.data.taskId)).data.status,'succeeded')
  assert.equal(starts,1);assert.equal(stops,1)
  assert.equal(store.apps()[0].runtime.workspaceDir,source.workspaceDir)
})
