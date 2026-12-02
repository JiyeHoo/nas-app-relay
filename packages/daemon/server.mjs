import http from 'node:http';
import { safeRequestPath } from '../core/security.mjs';
import { bridgeAuth } from './bridge-auth.mjs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { redactSecret } from '../core/redact.mjs';
import { handleApi, httpError } from './api-v1.mjs';

const uiRoot = fileURLToPath(new URL('../ui/', import.meta.url));
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
const readMethods = new Set(['GET', 'HEAD']);

async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 32768) throw httpError(413, 'BODY_TOO_LARGE', '请求内容超过 32 KB');
    parts.push(part);
  }
  if (!size) return {};
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw httpError(415, 'JSON_REQUIRED', '请使用 JSON 提交请求');
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw httpError(400, 'INVALID_JSON', '请求需要一个 JSON 对象');
  }
}

export function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function createServer(store, services = {}) {
  const bridge = bridgeAuth(store.key('internal-bridge'));
  return http.createServer({ headersTimeout: 15000, requestTimeout: 30000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      if (bridge.handshake(req,res)) return;
      if (!bridge.authorized(req))
        throw httpError(401, 'UNAUTHORIZED', '需要管理员登录');
      if (services.ready === false) throw httpError(503, 'STARTING', '正在恢复已安装的应用');
      const readOnly = readMethods.has(req.method);
      const origins = Object.values(store.config().channels).map(channel => channel.origin);
      if (req.headers['sec-fetch-site'] === 'cross-site' ||
          ((!readOnly || req.headers.origin !== undefined) && !origins.includes(req.headers.origin)))
        throw httpError(403, 'ORIGIN_DENIED', '请求来源与入口设置不匹配');

      const [pathname, query = ''] = req.url.split(/\?(.*)/s);
      if (!safeRequestPath(req.url) || !/^\/[a-zA-Z0-9._/-]*$/.test(pathname))
        throw httpError(400, 'INVALID_PATH', '请求路径无效');

      if (pathname.startsWith('/api/v1/')) {
        const body = readOnly ? {} : await readBody(req);
        const result = await handleApi({ store, services, req, res, pathname: pathname.slice(7), query: new URLSearchParams(query), body });
        if (result !== undefined) sendJson(res, result.status || 200, result.body);
        return;
      }

      if (readOnly) {
        const filename = pathname === '/' ? 'index.html' : pathname.slice(1);
        const type = mime[path.extname(filename)];
        if (type && !filename.split('/').some(component => component.startsWith('.'))) {
          let data;
          try { data = await readFile(path.join(uiRoot, filename)); }
          catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
          if (data) {
            res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
            res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
            return res.end(req.method === 'HEAD' ? undefined : data);
          }
        }
      }
      throw httpError(404, 'NOT_FOUND', '找不到该页面');
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = error.status || 500;
      const message = status === 500 ? '操作失败，请检查控制台运行环境' : redactSecret(error.message);
      sendJson(res, status, { code: error.code || 'INTERNAL_ERROR', message, ...(error.taskId && {taskId: error.taskId}) });
    }
  });
}
