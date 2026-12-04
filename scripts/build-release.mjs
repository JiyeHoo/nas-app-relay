import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageConsoleRelease } from '../packages/core/console-release.mjs'
import { consoleAssetUrl, consoleFilename, consoleNotesUrl, consoleTag, validateConsoleEntry } from '../packages/core/console-manifest.mjs'

const source = fileURLToPath(new URL('../',import.meta.url))
const [requested,out = 'dist'] = process.argv.slice(2)
const output = resolve(out)
const {version} = JSON.parse(readFileSync(join(source,'package.json'),'utf8'))
if (requested && ![version,consoleTag(version)].includes(requested)) throw Error('发行标签须与 package.json 一致')
const staging = mkdtempSync(join(tmpdir(),'nas-relay-release-'))
const minNodeVersion = '24.9.0'
mkdirSync(output,{recursive:true})
try {
  const {target,releaseHash,pluginHash}=stageConsoleRelease(staging,source)
  const dir=join(staging,target)
  writeFileSync(join(dir,'release-meta.json'),JSON.stringify({version,releaseHash,pluginHash,minNodeVersion})+'\n')
  const filename=consoleFilename(version)
  const path=join(output,filename)
  const pack = spawnSync('python3',['-c',`
import gzip, os, sys, tarfile
root, target = sys.argv[1:]
def normalize(info):
    info.uid = info.gid = info.mtime = 0
    info.uname = info.gname = ""
    return info
with open(target, "wb") as f:
    with gzip.GzipFile(fileobj=f, filename="", mode="wb", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as archive:
            archive.add(root, arcname="nas-app-relay", filter=normalize)
`,dir,path],{stdio:'inherit',timeout:30000})
  if (pack.error || pack.status !== 0) throw Error('无法生成安装包')
  const bytes=readFileSync(path)
  const sha256=createHash('sha256').update(bytes).digest('hex')
  const entry=validateConsoleEntry({version,tag:consoleTag(version),channel:'stable',
    releasedAt:new Date().toISOString(),minNodeVersion,pluginHash,breaking:false,
    summary:process.env.NAS_RELAY_RELEASE_SUMMARY || '应用中心 '+version,
    highlights:process.env.NAS_RELAY_RELEASE_HIGHLIGHTS?.split('\n').filter(Boolean) || [],
    releaseNotesUrl:consoleNotesUrl(version),
    artifact:{filename,format:'tar.gz',url:consoleAssetUrl(version),sha256,bytes:bytes.length},
  })
  writeFileSync(join(output,'SHA256SUMS'),sha256+'  '+filename+'\n')
  writeFileSync(join(output,'release-entry.json'),JSON.stringify(entry,null,2)+'\n')
  console.log(path)
} finally { rmSync(staging,{force:true,recursive:true}) }
