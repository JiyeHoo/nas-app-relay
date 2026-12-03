import { crc32 } from 'node:zlib';

export const maxIconBytes = 256 * 1024;
export const maxScreenshotBytes = 2 * 1024 * 1024;
export const maxScreenshots = 6;

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxDimension = 4096;
const validAppId = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const iconName = /^icon\.(?:png|webp)$/;
const screenshotName = /^screenshots\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.(?:png|webp)$/;
const pngDepths = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);

export function validMediaPath(appId, path, kind) {
  if (typeof appId !== 'string' || !validAppId.test(appId) || typeof path !== 'string') return false;
  const prefix = `apps/${appId}/`;
  if (!path.startsWith(prefix)) return false;
  const pattern = kind === 'icon' ? iconName : kind === 'screenshot' ? screenshotName : null;
  return pattern?.test(path.slice(prefix.length)) ?? false;
}

function dimensionsValid(width, height) {
  return width >= 1 && height >= 1 && width <= maxDimension && height <= maxDimension;
}

function validPng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('latin1', 12, 16) !== 'IHDR' || !dimensionsValid(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) ||
      !pngDepths.get(bytes[25])?.includes(bytes[24]) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1 ||
      crc32(bytes.subarray(12, 29)) !== bytes.readUInt32BE(29)) return false;
  let hasBitmap = false;
  for (let start = 33; start + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(start);
    const type = bytes.toString('latin1', start + 4, start + 8);
    const end = start + 12 + length;
    if (end > bytes.length || !/^[A-Za-z]{4}$/.test(type) || ['IHDR', 'acTL', 'fcTL', 'fdAT'].includes(type) ||
        crc32(bytes.subarray(start + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return false;
    if (type === 'IDAT' && length) hasBitmap = true;
    if (type === 'IEND') return hasBitmap && length === 0 && end === bytes.length;
    start = end;
  }
  return false;
}

function webpDimensions(type, data) {
  if (type === 'VP8 ' && data.length > 10 && (data[0] & 1) === 0 && data.readUIntBE(3, 3) === 0x9d012a)
    return [data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff];
  if (type === 'VP8L' && data.length > 5 && data[0] === 0x2f) {
    const bits = data.readUInt32LE(1);
    if ((bits >>> 29) === 0) return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return null;
}

function validWebp(bytes) {
  if (bytes.length < 26 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP' ||
      bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  let canvas, bitmap;
  let start = 12;
  while (start + 8 <= bytes.length) {
    const type = bytes.toString('latin1', start, start + 4);
    const length = bytes.readUInt32LE(start + 4);
    const end = start + 8 + length;
    const next = end + (length % 2);
    if (next > bytes.length || (next !== end && bytes[end] !== 0) || type === 'ANIM' || type === 'ANMF') return false;
    const data = bytes.subarray(start + 8, end);
    if (type === 'VP8X') {
      if (start !== 12 || length !== 10 || (data[0] & 0xc3) || data.readUIntBE(1, 3) !== 0) return false;
      canvas = [data.readUIntLE(4, 3) + 1, data.readUIntLE(7, 3) + 1];
      if (!dimensionsValid(...canvas)) return false;
    } else if (type === 'VP8 ' || type === 'VP8L') {
      if (bitmap) return false;
      bitmap = webpDimensions(type, data);
      if (!bitmap || !dimensionsValid(...bitmap)) return false;
    }
    start = next;
  }
  return start === bytes.length && !!bitmap && (!canvas || (bitmap[0] === canvas[0] && bitmap[1] === canvas[1]));
}

export function verifiedImageType(bytes, path) {
  if (!(bytes instanceof Uint8Array)) throw new Error('图片格式无效');
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length <= maxScreenshotBytes && typeof path === 'string') {
    if (path.endsWith('.png') && validPng(data)) return 'image/png';
    if (path.endsWith('.webp') && validWebp(data)) return 'image/webp';
  }
  throw new Error('图片须为静态 PNG 或 WebP，边长不能超过 4096 像素');
}
