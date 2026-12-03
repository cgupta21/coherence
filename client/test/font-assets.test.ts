import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
const load=createRequire(import.meta.url);
const module=load('next/dist/compiled/@next/font/dist/fontkit');
const parse=module.default||module;
const manifest=JSON.parse(readFileSync(resolve('src/fonts/manifest.json'),'utf8'));

test('redistributed fonts and public licenses match pinned provenance and exact hashes',()=>{
 assert.equal(manifest.fonts.length,2);
 for(const record of manifest.fonts){
  const data=readFileSync(resolve('src/fonts',record.file));
  assert.equal(data.subarray(0,4).toString(),'wOF2');assert.equal(data.length,record.bytes);
  assert.equal(createHash('sha256').update(data).digest('hex'),record.sha256);
  const font=parse(data);assert.equal(font.familyName,record.family);assert.equal(font.version,record.version);
  // Fontkit includes cmap's U+FFFF sentinel for Sora even though it maps to .notdef.
  assert.equal(font.characterSet.filter((code:number)=>font.glyphForCodePoint(code).id!==0).length,record.characters);
  assert.match(record.upstream.url,/^https:\/\/raw\.githubusercontent\.com\/google\/fonts\/[a-f0-9]{40}\/ofl\//);
  assert.match(record.upstream.sha256,/^[a-f0-9]{64}$/);assert.match(record.upstreamCommit,/^[a-f0-9]{40}$/);
  const license=readFileSync(resolve('public','.'+record.license.publicPath));
  assert.equal(createHash('sha256').update(license).digest('hex'),record.license.sha256);
  assert.ok(license.toString().startsWith(record.license.copyright));
  assert.match(license.toString(),/SIL OPEN FONT LICENSE Version 1\.1/);
  assert.ok(font.variationAxes.wght.min<=400&&font.variationAxes.wght.max>=700);
 }
});

test('Inter retains required multilingual coverage; both families provide existing UI weights',()=>{
 for(const record of manifest.fonts){const font=parse(readFileSync(resolve('src/fonts',record.file)));for(const c of 'Aa ffi café 123 – ©')assert.ok(font.characterSet.includes(c.codePointAt(0)),record.family+' '+c);if(record.family==='Inter')for(const c of 'Ελληνικά Кириллица Tiếng Việt')assert.ok(font.characterSet.includes(c.codePointAt(0)),c);assert.equal(record.style,'normal');assert.equal(record.weights,record.family==='Inter'?'100 900':'400 700');}
});

test('build guard refuses actual external socket attempts while preserving loopback IPC',()=>{
 const guard=resolve('../scripts/build-network-guard.cjs');
 const blocked=spawnSync(process.execPath,['--require',guard,'-e',`try{require('node:net').connect(443,'fonts.googleapis.com');process.exit(2)}catch(e){process.exit(e.code==='EACCES'?0:3)}`],{encoding:'utf8',timeout:10000});assert.equal(blocked.status,0,blocked.stderr);
 const local=spawnSync(process.execPath,['--require',guard,'-e',`const net=require('node:net'),s=net.createServer(c=>c.end());s.listen(0,'127.0.0.1',()=>{const c=net.connect(s.address().port,'127.0.0.1');c.on('end',()=>s.close());c.on('error',()=>process.exit(2));});`],{encoding:'utf8',timeout:10000});assert.equal(local.status,0,local.stderr);
});
