import test from 'node:test'
import assert from 'node:assert/strict'
import { directoryPicker, settingsPanel } from '../packages/ui/js/storage-settings.js'

const storage={
  defaultDataRoot:'/mnt/share/NAS应用数据',defaultAvailable:true,volumes:[
    {kind:'system',browseRoot:'/srv/relay/apps',mountPoint:'/',totalBytes:32e9,freeBytes:1e9,writable:true},
    {kind:'hdd',browseRoot:'/mnt/share',mountPoint:'/mnt/share',totalBytes:3e12,freeBytes:2.5e12,writable:true,isDefault:true},
  ],
}

test('存储设置使用设备容量、选中主题和默认数据卷，并在默认卷失联时提示',()=>{
  const state={storage,preference:'dark'}
  const html=settingsPanel(state)
  assert.match(html,/剩余 2.5 TB/)
  assert.match(html,/剩余 1 GB/)
  assert.match(html,/data-id="dark" aria-pressed="true"/)
  assert.doesNotMatch(html,/不足 2 GB/)
  const low=structuredClone(storage)
  low.volumes[0].isDefault=true; low.volumes[1].isDefault=false
  assert.match(settingsPanel({storage:low}),/不足 2 GB/)
  assert.match(settingsPanel({storage:{...storage,defaultAvailable:false}}),/上次选定的数据目录暂时不可用/)
})

test('目录选择器限制系统盘操作，并转义 NAS 文件夹名称',()=>{
  const state={storage,drawer:{purpose:'default',list:null}}
  assert.ok(directoryPicker(state).includes('data-path="/mnt/share"'))
  state.drawer.list={path:'/mnt/share',parent:null,dirs:[{name:'<照片>',path:'/mnt/share/<照片>'}]}
  let html=directoryPicker(state)
  assert.match(html,/&lt;照片&gt;/)
  assert.doesNotMatch(html,/<照片>/)
  assert.match(html,/id="mkdir-form"/)
  state.drawer.list={path:'/srv/relay/apps',parent:null,dirs:[]}
  html=directoryPicker(state)
  assert.doesNotMatch(html,/id="mkdir-form"/)
})

