const amount = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2, useGrouping:false})

// Disk capacities use decimal units (1 GB = 1,000,000,000 bytes).
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const [scale, unit] = bytes >= 1e12 ? [1e12,'TB'] : bytes >= 1e9 ? [1e9,'GB'] : [1e6,'MB']
  return amount.format(bytes / scale) + ' ' + unit
}
