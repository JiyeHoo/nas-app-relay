import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32} from 'node:zlib';
import {maxIconBytes,maxScreenshotBytes,maxScreenshots,verifiedImageType} from '../packages/core/store-image.mjs';

const root = new URL('../', import.meta.url);
const scaffold = new URL('store-template/', root);
const json = path => JSON.parse(readFileSync(path,'utf8'));
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function copyStore(t) {
  const checkout = mkdtempSync(join(tmpdir(),'relay-store-template-'));
  t.after(() => rmSync(checkout,{recursive:true,force:true}));
  cpSync(fileURLToPath(scaffold),checkout,{recursive:true});
  const entry = join(checkout,'scripts/build-index.mjs');
  const env = {...process.env,GITHUB_REPOSITORY:''};
  const build = () => execFileSync(process.execPath,[entry],{env,encoding:'utf8'});
  const tryBuild = () => spawnSync(process.execPath,[entry],{env,encoding:'utf8'});
  return {checkout,indexPath:join(checkout,'index.json'),build,tryBuild};
}

test('standalone store scaffold validates both manifests and generates a stable public index', t => {
  const {checkout,indexPath,build,tryBuild} = copyStore(t);
  const tracked = json(indexPath);
  assert.match(build(),/2 个应用/);
  assert.deepEqual(json(indexPath),tracked);
  rmSync(indexPath);
  assert.match(build(),/2 个应用/);
  const index = json(indexPath);
  assert.ok(Number.isFinite(Date.parse(index.generatedAt)));
  assert.equal(index.repo,'JiyeHoo/nas-app-store');
  assert.equal(index.schemaVersion,1);
  assert.deepEqual(index.apps.map(app=>app.id),['dsh','filebrowser']);
  assert.deepEqual(index.apps[0],json(new URL('templates/dsh/manifest.json',root)));
  assert.deepEqual(index.apps[1],json(new URL('apps/filebrowser/manifest.json',scaffold)));
  for (const app of index.apps) {
    const path = `apps/${app.id}/icon.png`;
    const icon = readFileSync(join(checkout,path));
    assert.deepEqual(index.media[app.id],{icon:{path,sha256:digest(icon),bytes:icon.length},screenshots:[]});
  }
  const manifest = join(checkout,'apps/filebrowser/manifest.json');
  const invalid = json(manifest);
  invalid.versions[0].strategies[0].sha256 = 'invalid';
  writeFileSync(manifest,JSON.stringify(invalid));
  const rejected = tryBuild();
  assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/apps\/filebrowser\/manifest\.json/);
  assert.deepEqual(json(indexPath),index);
});

test('uploaded screenshots use filename order and optional manifest titles without changing the app manifest', t => {
  const {checkout,indexPath,build} = copyStore(t);
  const app = join(checkout,'apps/filebrowser');
  const screenshots = join(app,'screenshots');
  mkdirSync(screenshots);
  const png = readFileSync(join(app,'icon.png'));
  writeFileSync(join(screenshots,'02_upload-list.webp'),webp);
  writeFileSync(join(screenshots,'01_overview.png'),png);
  const manifest = json(join(app,'manifest.json'));
  manifest.screenshots.push({title:'文件列表',src:'screenshots/02_upload-list.webp'});
  writeFileSync(join(app,'manifest.json'),JSON.stringify(manifest));
  build();
  const index = json(indexPath);
  assert.deepEqual(index.apps.find(item=>item.id==='filebrowser'),manifest);
  assert.deepEqual(index.media.filebrowser.screenshots,[
    {path:'apps/filebrowser/screenshots/01_overview.png',title:'01 overview',sha256:digest(png),bytes:png.length},
    {path:'apps/filebrowser/screenshots/02_upload-list.webp',title:'文件列表',sha256:digest(webp),bytes:webp.length},
  ]);
  build();
  assert.deepEqual(json(indexPath),index);
});

test('the store requires an icon and refuses invalid images and excessive screenshots', t => {
  const {checkout,indexPath,tryBuild} = copyStore(t);
  const index = readFileSync(indexPath);
  const app = join(checkout,'apps/filebrowser');
  const icon = join(app,'icon.png');
  const original = readFileSync(icon);
  function rejected(message) {
    const reply = tryBuild();
    assert.equal(reply.status,1);
    assert.match(reply.stderr,message);
    assert.deepEqual(readFileSync(indexPath),index);
  }
  const second = join(app,'icon.webp');
  rmSync(icon);
  rejected(/必须提供 icon\.png 或 icon\.webp/);
  writeFileSync(icon,original);
  writeFileSync(second,webp);
  rejected(/只能提交一个/);
  rmSync(second);
  writeFileSync(icon,Buffer.alloc(maxIconBytes + 1));
  rejected(/256 KiB/);
  writeFileSync(icon,'<svg xmlns="http://www.w3.org/2000/svg"/>');
  rejected(/静态 PNG 或 WebP/);
  writeFileSync(icon,original);

  const screenshots = join(app,'screenshots');
  mkdirSync(screenshots);
  const shot = join(screenshots,'overview.png');
  writeFileSync(shot,Buffer.alloc(maxScreenshotBytes + 1));
  rejected(/2048 KiB/);
  rmSync(shot);
  symlinkSync(icon,shot);
  rejected(/普通图片文件/);
  rmSync(shot);
  writeFileSync(join(screenshots,'space in name.png'),original);
  rejected(/截图文件名无效/);
  rmSync(join(screenshots,'space in name.png'));
  for (let i = 0; i <= maxScreenshots; ++i) writeFileSync(join(screenshots,i + '.png'),original);
  rejected(/最多提交 6 张截图/);
});

test('bitmap validation matches the stated extension and bounds the decoded dimensions', () => {
  const png = readFileSync(new URL('apps/filebrowser/icon.png',scaffold));
  assert.equal(verifiedImageType(png,'icon.png'),'image/png');
  assert.equal(verifiedImageType(webp,'icon.webp'),'image/webp');
  assert.throws(()=>verifiedImageType(webp,'icon.png'),/PNG 或 WebP/);
  assert.throws(()=>verifiedImageType(webp.subarray(0,-1),'icon.webp'),/PNG 或 WebP/);
  const wide = Buffer.from(png);
  wide.writeUInt32BE(4097,16);
  wide.writeUInt32BE(crc32(wide.subarray(12,29)),29);
  assert.throws(()=>verifiedImageType(wide,'icon.png'),/4096/);
});

test('independent store and console share the same manifest validation rules', () => {
  for (const file of ['template-schema.mjs','store-urls.mjs','store-image.mjs']) {
    assert.deepEqual(readFileSync(new URL('scripts/lib/'+file,scaffold)),
      readFileSync(new URL('packages/core/'+file,root)),file);
  }
});
