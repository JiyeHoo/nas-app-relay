import { btn, esc, icon } from './components.js'

function card(id, symbol, name, content) {
  return `<article class="guide-card" id="${id}" tabindex="-1"><div class="guide-card-icon">${icon(symbol)}</div>
    <h3>${name}</h3>${content}</article>`
}

export function guideView(state) {
  const mobile = state.config?.channels?.mobile?.origin
  return `<div class="guide-grid">
    ${card('guide-first','book','新手 3 分钟上手',`<ol class="guide-steps">
      <li>打开应用商店，选择 DeepSeek Harness，查看预览和数据目录。选好访问设备，再点「立即安装」。</li>
      <li>顶栏的「安装进度」显示下载、启动与入口检查的进度。完成后回到「我的应用」。</li>
      <li>点「打开应用」，按页面提示登录。首次使用时在应用右上角的设置中填入模型服务的 API Key，再发送第一条消息。</li></ol>
      <div class="guide-action"><button type="button" class="btn sm" data-nav="library">去应用商店</button></div>`)}
    ${card('guide-phone','phone','手机远程访问图解',`<div class="guide-flow" aria-label="手机连接路径"><span>${icon('phone')}迅雷 App</span>${icon('arrow')}<span>${icon('custom')}同机浏览器</span>${icon('arrow')}<span>${icon('server')}NAS</span></div>
      <p>在 Android 手机上的迅雷私有云选中这台 NAS，打开 OpenClaw 并保持连接。再用同一部手机扫描应用的二维码，或在浏览器粘贴「手机打开」里的地址。</p>
      <p><code>127.0.0.1:5050</code> 是迅雷中继常用的手机本机入口。迅雷 App 把同机浏览器的请求送到 NAS。${mobile ? '本机当前设置为 <code>' + esc(mobile) + '</code>。' : ''}</p>
      <details class="guide-note"><summary>打不开时检查这三项</summary><ol class="guide-steps"><li>回到迅雷私有云，确认这台设备的 OpenClaw 页面能打开，保留后台连接。</li><li>在控制台的「访问与转发」确认这个应用已开启手机远程访问。</li><li>重新复制「手机打开」里的完整地址，在同一手机的浏览器重试；需要时先登录。</li></ol></details>`)}
    ${card('guide-storage','disk','机械硬盘与系统盘怎样分工',`<ul class="guide-steps">
      <li><b>机械硬盘数据盘</b> 存放托管应用的工作文件、媒体资源和可复用的安装包。将它选作默认目录后，新应用会优先使用这里。</li>
      <li><b>系统盘私有区</b> 保存访问密钥、控制台设置和运行记录。未挂载数据盘时，先到「存储与设置」核对可用空间。</li>
      <li><b>找回文件</b> 在应用的「运行与版本管理」查看工作目录。选择了 NAS 的共享目录后，也能从迅雷私有云或电脑文件管理器访问。</li></ul>
      <div class="guide-action"><button type="button" class="btn sm" data-nav="settings">查看存储与设置</button></div>`)}
    ${card('guide-custom','link','如何接入其他自建网页应用',`<ol class="guide-steps">
      <li>在应用的启动设置中找到本机端口，并确认服务正在迅雷 NAS 上运行。只接入自己管理并信任的网页。</li>
      <li>点「接入其他应用」，选图标，填写名称、端口与网址短名，等待连接检查。</li>
      <li>选择「由控制台统一加登录锁」，或使用应用已有的登录页。选好电脑和手机入口，确认接入。</li></ol>
      <details class="guide-note"><summary>页面空白或图片加载失败</summary><p>如果应用支持子路径，在它的设置中将基础网址（常见名称为 <code>BASE_URL</code>）设为访问与转发中的完整应用路径；按该应用说明选择是否保留前缀，再重启原服务。</p></details>
      <div class="guide-action">${btn('接入新应用','adopt','','sm')}</div>`)}
    ${card('guide-operations','shield','常见操作放心说明',`<ul class="guide-steps">
      <li><b>关闭入口</b> 只关闭所选设备的访问，保留应用和数据。</li>
      <li><b>升级与回退</b> 托管应用升级失败时会尝试恢复原版本。到「安装进度」查看恢复结果，或从「管理」选择已保留的版本。</li>
      <li><b>卸载应用</b> 默认保留会话和工作文件。勾选清除专用数据时会要求确认应用名称。</li>
      <li><b>取消首页关联</b> 只移除外部应用在中心的入口，原服务和文件继续由你管理。</li></ul>`)}
    </div><details class="guide-admin-box" id="guide-admin"><summary>平台管理员进阶 · 模板上架与离线安装</summary>
      <h3>添加商店模板</h3><p>在 <code>templates/&lt;id&gt;/manifest.json</code> 中声明版本、支持的设备、官方安装包地址和 SHA-256，填写名称、分类、图标和使用说明。重新加载商店后即可看到新卡片。当前托管安装器支持兼容 DSH 启动和登录流程的应用。FileBrowser、Memos 等通用服务可先独立部署，再从「接入其他应用」关联。</p>
      <h3>使用离线包</h3><p>把对应版本的官方安装包放到 NAS，从商店选择「导入离线安装包」。核验成功后，安装器会复用匹配的缓存并再次校验完整性。默认数据盘可用时，离线包缓存在数据根目录的 <code>_cache</code> 下。</p>
      <h3>命令速查</h3><dl class="cli-list"><dt>查看系统环境</dt><dd><code>nas-relay doctor</code></dd><dt>列出应用</dt><dd><code>nas-relay list</code></dd><dt>查看模板</dt><dd><code>nas-relay templates list</code></dd><dt>检查应用入口</dt><dd><code>nas-relay route check &lt;应用 ID&gt;</code></dd><dt>查看任务记录</dt><dd><code>nas-relay tasks list</code></dd></dl>
    </details>`
}
