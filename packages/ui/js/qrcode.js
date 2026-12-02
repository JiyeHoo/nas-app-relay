import qrcodegen from './vendor/qrcodegen.js'

// Encode the address alone. A four-module quiet zone remains white in either theme.
export function qrSvg(address) {
  const url = new URL(address)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('二维码仅支持不含凭据的入口地址')
  }
  const qr = qrcodegen.QrCode.encodeText(address, qrcodegen.QrCode.Ecc.MEDIUM)
  const path = []
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) if (qr.getModule(x, y)) path.push(`M${x + 4} ${y + 4}h1v1h-1z`)
  }
  const size = qr.size + 8
  return `<svg class="qr-svg" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="手机访问地址二维码" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="white"/><path d="${path.join(' ')}" fill="black"/></svg>`
}
