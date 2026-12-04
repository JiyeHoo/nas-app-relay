import { lstatSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateTemplate } from './lib/template-schema.mjs';
import { maxIconBytes, maxScreenshotBytes, maxScreenshots, validMediaPath, verifiedImageType } from './lib/store-image.mjs';

import { validateConsoleManifest } from './lib/console-manifest.mjs';

const appsDir = new URL('../apps/', import.meta.url);
const indexPath = new URL('../index.json', import.meta.url);
const maxBytes = 2 * 1024 * 1024;

function readJson(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('需要 2 MiB 以内的 JSON 文件');
  return JSON.parse(readFileSync(file, 'utf8'));
}

function image(file, path, max) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size === 0 || stat.size > max) throw new Error(`${path} 须为 ${max / 1024} KiB 以内的普通图片文件`);
  const bytes = readFileSync(file);
  if (bytes.length !== stat.size) throw new Error(`${path} 在构建期间发生变化`);
  try { verifiedImageType(bytes, path); }
  catch (error) { throw new Error(`${path} · ${error.message}`); }
  return {path, sha256:createHash('sha256').update(bytes).digest('hex'), bytes:bytes.length};
}

function readMedia(directory, manifest) {
  const {id} = manifest;
  const prefix = `apps/${id}/`;
  const files = readdirSync(directory,{withFileTypes:true});
  const icons = files.filter(file => /^icon\./i.test(file.name));
  if (!icons.length) throw new Error('上架必须提供 icon.png 或 icon.webp');
  if (icons.length > 1) throw new Error('每个应用只能提交一个 icon.png 或 icon.webp');
  const iconName = icons[0].name;
  if (!validMediaPath(id,prefix + iconName,'icon')) throw new Error('图标须命名为 icon.png 或 icon.webp');
  const icon = image(new URL(iconName,directory),prefix + iconName,maxIconBytes);

  const screenshotDirectory = files.find(file => file.name === 'screenshots');
  if (screenshotDirectory && !screenshotDirectory.isDirectory()) throw new Error('screenshots 须为普通目录');
  const screenshotsDirectory = new URL('screenshots/',directory);
  const names = screenshotDirectory ? readdirSync(screenshotsDirectory).sort() : [];
  if (names.length > maxScreenshots) throw new Error(`每个应用最多提交 ${maxScreenshots} 张截图`);
  const titles = new Map();
  for (const {title, src} of manifest.screenshots ?? []) {
    if (!src?.startsWith('screenshots/')) continue;
    if (!validMediaPath(id,prefix + src,'screenshot') || !names.includes(src.slice('screenshots/'.length)))
      throw new Error(`截图标题引用了无效或缺失的文件 ${src}`);
    if (titles.has(src)) throw new Error(`截图标题重复引用 ${src}`);
    titles.set(src,title.trim());
  }
  const screenshots = names.map(name => {
    const path = 'screenshots/' + name;
    if (!validMediaPath(id,prefix + path,'screenshot')) throw new Error(`截图文件名无效 ${path}`);
    const title = titles.get(path) || name.replace(/\.(?:png|webp)$/,'').replace(/[-_]+/g,' ');
    return {...image(new URL(path,directory),prefix + path,maxScreenshotBytes), title};
  });
  return {icon,screenshots};
}

function buildIndex() {
  const media = {};
  const apps = readdirSync(appsDir, {withFileTypes:true}).filter(entry => !entry.name.startsWith('.'))
    .sort((a,b) => a.name.localeCompare(b.name, 'en')).map(entry => {
      const directory = new URL(encodeURIComponent(entry.name) + '/',appsDir);
      let manifest;
      try {
        if (!entry.isDirectory()) throw new Error('应用应存放在独立目录');
        manifest = readJson(new URL('manifest.json',directory));
        if (manifest?.id !== entry.name) throw new Error('清单 ID 必须和目录名一致');
        validateTemplate(manifest, {remote:true});
      } catch (error) {
        throw new Error('apps/' + entry.name + '/manifest.json · ' + error.message);
      }
      try {
        media[manifest.id] = readMedia(directory,manifest);
      } catch (error) {
        throw new Error('apps/' + entry.name + ' · ' + error.message);
      }
      return manifest;
    });

  const fields = {schemaVersion:1, storeName:'NAS App Relay 社区应用商店',
    repo:process.env.GITHUB_REPOSITORY || 'JiyeHoo/nas-app-store', apps, media};
  try {
    const manifest=readJson(new URL('../platform/nas-app-relay.json',import.meta.url));
    fields.platform={console:validateConsoleManifest(manifest)};
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let previous;
  try { previous = readJson(indexPath); } catch { /* Regenerate missing or invalid output. */ }
  if (previous && Number.isFinite(Date.parse(previous.generatedAt))) {
    const {generatedAt, ...oldFields} = previous;
    if (isDeepStrictEqual(fields, oldFields)) return apps.length;
  }
  const json = JSON.stringify({generatedAt:new Date().toISOString(), ...fields}, null, 2) + '\n';
  if (Buffer.byteLength(json) > maxBytes) throw new Error('生成的商店索引超出 2 MiB');
  const staging = new URL('../.index-' + randomUUID() + '.tmp', import.meta.url);
  try {
    writeFileSync(staging, json, {flag:'wx'});
    renameSync(staging, indexPath);
  } finally {
    rmSync(staging, {force:true});
  }
  return apps.length;
}

try {
  console.log('已校验 ' + buildIndex() + ' 个应用，index.json 可供控制台读取');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
