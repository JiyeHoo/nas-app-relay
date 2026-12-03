import { appIcon, btn, esc } from './components.js'

const iconChoices = {custom:'网页',files:'文件',notes:'笔记',monitor:'监控',assistant:'AI 助手',media:'影音',terminal:'终端'}
export function suggestedSlug(name, apps) {
  let base = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')
  if (!/^[a-z]/.test(base)) base = base ? 'app-' + base : 'my-app'
  base = base.slice(0,55).replace(/-$/,'')
  const taken = new Set(apps.flatMap(a=>[a.id,a.routing?.slug]))
  let slug = base
  for (let n=2; taken.has(slug); n++) slug = base + '-' + n
  return slug
}
export function newWizard(apps) {
  return {step:1,name:'',slug:suggestedSlug('',apps),manualSlug:false,port:'',icon:'custom',authMode:'relay-gateway-session',
    keepPrefix:false,websocketPaths:'',lan:true,mobile:false,probe:null}
}
export function existingService(state) {
  const result = state.detection
  if (!result) return '<p class="muted" role="status">正在检查 NAS 上已有的 DSH…</p>'
  if (result.error) return '<div class="info-banner warn">暂时无法检查已有 DSH。' + btn('重新检查','detect','','sm') + '</div>'
  return (result.candidates || []).filter(candidate=>!state.apps.some(app=>app.id===candidate.id)).map(app=>
    `<div class="info-banner ok"><b>发现 NAS 上正在运行的 ${esc(app.name)}</b><p>关联后，可以从首页继续使用原来的会话和文件。</p>${btn('一键关联','register',app.id,'sm')}</div>`).join('')
}
export function wizardBody(state) {
  const w = state.drawer.form
  const steps = ['基本信息','安全保护','访问入口'].map((name,i)=>
    `<li class="wiz-step ${i+1===w.step?'active':i+1<w.step?'done':''}" ${i+1===w.step?'aria-current="step"':''}><span>${i+1}</span> ${name}</li>`).join('')
  let fields
  if (w.step===1) {
    fields = `<p class="muted">只接入你管理并信任的网页。接入后，它会使用和控制台相同的网站地址。</p><fieldset class="icon-selector"><legend>应用图标</legend>${Object.entries(iconChoices).map(([key,title])=>
      `<label title="${title}"><input type="radio" name="icon" value="${key}" ${w.icon===key?'checked':''} aria-label="${title}">${appIcon(key,36)}</label>`).join('')}</fieldset>
      <label class="form-field">应用名称<input name="name" value="${esc(w.name)}" maxlength="80" required placeholder="例如：我的文件"></label>
      <label class="form-field">本机端口<input type="number" name="port" min="1024" max="65535" step="1" inputmode="numeric" required value="${esc(w.port)}" placeholder="例如：8088"><small>填写这个网页在 NAS 上已启动的端口。</small></label>
      <label class="form-field">网址短名<input name="slug" maxlength="63" pattern="[a-z](?:[a-z0-9\\-]{0,61}[a-z0-9])?" value="${esc(w.slug)}" required autocomplete="off"><small>用于生成入口，可使用小写英文字母、数字和短横线。</small></label>`
  } else if (w.step===2) {
    fields = `<p class="info-banner ok">已连上这个网页服务。</p>
      ${(w.probe?.warnings || []).map(v=>`<div class="info-banner warn">${esc(v.message)}</div>`).join('')}
      <fieldset class="access-choices"><legend>谁可以打开这个应用？</legend>
      ${[['relay-gateway-session','由控制台统一加登录锁（推荐）','访问前需先使用 OpenClaw 管理员令牌登录。'],['app-native-only','使用应用自带的登录页','请选择已经设好登录保护的应用。']].map(([value,title,desc])=>
        `<label class="check-row"><div><b>${title}</b><span>${desc}</span></div><input type="radio" name="authMode" value="${value}" ${w.authMode===value?'checked':''}></label>`).join('')}</fieldset>
      <details class="adv-accordion"><summary>高级选项</summary><label class="choice"><input type="checkbox" name="keepPrefix" ${w.keepPrefix?'checked':''}>保留网址前缀</label><p>仅当应用已配置在 /openclaw/apps/${esc(w.slug)}/ 下运行时开启。若页面图片或样式缺失，请检查应用的基础网址设置。</p><label class="form-field">实时连接路径（可选）<textarea name="websocketPaths" rows="2" placeholder="按应用说明填写，每行一条">${esc(w.websocketPaths)}</textarea></label></details>`
  } else {
    const path = '/openclaw/apps/' + w.slug + '/'
    fields = ['lan','mobile'].map(ch=>`<label class="check-row"><div><b>${ch==='lan'?'家里电脑访问':'手机远程访问'}</b><span class="channel-url">${esc(state.config.channels[ch].origin+path)}</span></div><input type="checkbox" name="${ch}" ${w[ch]?'checked':''}></label>`).join('')
  }
  return `<div id="existing-dsh">${w.step===1?existingService(state):''}</div>
    <ol class="wizard-steps" aria-label="接入步骤">${steps}</ol><form id="access-form">${fields}<p class="form-error" role="alert" hidden></p></form>`
}
export function wizardFooter(w) {
  return (w.step>1 ? btn('上一步','wizard-back') : btn('取消','close')) +
    `<button type="submit" form="access-form" class="btn primary">${['下一步：检测端口','下一步：选择入口','完成接入'][w.step-1]}</button>`
}
export function strategyFits(strategy, device) {
  return (!device?.arch || !strategy.arch || strategy.arch.includes(device.arch)) &&
    (!device?.platform || !strategy.platform || strategy.platform.includes(device.platform))
}
export function importChoices(templates, device) {
  return templates.filter(t => t.compatible !== false).flatMap(t=>(t.versions || []).flatMap(v=>(v.strategies || [])
    .filter(s => s.sha256 && strategyFits(s,device))
    .map(s=>({templateId:t.id,version:v.version,strategy:s.type,name:t.name,sha256:s.sha256,label:installMethod(s)}))))
}
export function installMethod(strategy) {
  const type = ({npm:'npm 安装包','python-wheel':'wheel 安装包','single-binary':'独立程序'})[strategy.type] || strategy.type
  const arch = (strategy.arch || []).map(v => v === 'arm64' ? 'ARM64' : v).join('/')
  const platform = (strategy.platform || []).map(v => ({linux:'Linux',darwin:'macOS',win32:'Windows'})[v] || v).join('/')
  return [arch,type].filter(Boolean).join(' ') + (platform ? '（' + platform + '）' : '')
}

