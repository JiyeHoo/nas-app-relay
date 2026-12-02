import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { materializeCachedArtifact } from '../packages/core/artifact-cache.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'nas-cache-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const output = join(root,'staging'), state = join(root,'state'), cache = join(state,'artifacts');
  mkdirSync(output,{mode:0o700});
  const bytes = Buffer.alloc(1024 * 1024 + 31,0xf3);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const strategy = {sha256,url:'https://registry.npmjs.org/@deepseek-ai/dsh/-/example.tgz'};
  const file = join(cache,sha256);
  const run = () => materializeCachedArtifact(root,strategy,output);
  return {root,state,cache,bytes,file,output,run};
}

test('缺省的缓存目录和缺失的制品由安装器选择在线下载',async t=>{
  const {state,cache,run} = fixture(t);
  assert.equal(await run(),null);
  mkdirSync(state,{mode:0o700});
  assert.equal(await run(),null);
  mkdirSync(cache,{mode:0o700});
  assert.equal(await run(),null);
});

test('分块复制到官方文件名并检查内容、权限；已有输出不会被替换',async t=>{
  const {cache,file,bytes,output,run} = fixture(t);
  mkdirSync(cache,{recursive:true,mode:0o700});
  writeFileSync(file,bytes,{mode:0o600});
  const dest = await run();
  assert.equal(dest,join(output,'example.tgz'));
  assert.ok(readFileSync(dest).equals(bytes));
  assert.equal(statSync(dest).mode & 0o777,0o600);
  writeFileSync(dest,'keep');
  await assert.rejects(run(),{code:'INVALID_ARTIFACT_CACHE'});
  assert.equal(readFileSync(dest,'utf8'),'keep');
  assert.ok(readFileSync(file).equals(bytes));
});

test('已存在的损坏、过大、权限不符或链接缓存阻断安装',async t=>{
  const {root,state,cache,file,bytes,output,run} = fixture(t);
  mkdirSync(cache,{recursive:true,mode:0o700});
  writeFileSync(file,Buffer.alloc(bytes.length),{mode:0o600});
  await assert.rejects(run(),/SHA-256/);
  assert.equal(existsSync(join(output,'example.tgz')),false);
  truncateSync(file,385 * 1024 * 1024);
  await assert.rejects(run(),/大小范围/);
  writeFileSync(file,bytes);
  chmodSync(file,0o644);
  await assert.rejects(run(),/0600/);
  chmodSync(file,0o600);
  linkSync(file,join(root,'linked'));
  await assert.rejects(run(),/普通文件/);
  rmSync(file);
  symlinkSync(join(root,'missing'),file);
  await assert.rejects(run(),{code:'INVALID_ARTIFACT_CACHE'});
  chmodSync(cache,0o750);
  await assert.rejects(run(),/0700/);
  rmSync(cache,{recursive:true});
  symlinkSync(output,cache);
  await assert.rejects(run(),{code:'INVALID_ARTIFACT_CACHE'});
  rmSync(state,{recursive:true});
  symlinkSync(output,state);
  await assert.rejects(run(),{code:'INVALID_ARTIFACT_CACHE'});
});
