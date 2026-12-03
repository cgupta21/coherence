/** Compare observable typography captured by font-browser.ts, not implementation text. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const [beforePath,afterPath,output]=process.argv.slice(2);
const before=JSON.parse(readFileSync(beforePath)),after=JSON.parse(readFileSync(afterPath));
assert.equal(before.evidence.length,52);assert.equal(after.evidence.length,52);
const normalize=s=>s.toLowerCase().replaceAll('"','').replace(/\s+/g,' ').trim();
const comparisons=[];
for(const current of after.evidence){
 const previous=before.evidence.find(e=>e.name===current.name&&e.width===current.width);assert.ok(previous);
 assert.equal(current.overflow,false,`${current.name}/${current.width} overflow`);
 assert.equal(current.height,previous.height,`${current.name}/${current.width} page height`);
 assert.equal(normalize(current.bodyFont),normalize(previous.bodyFont));
 const dimensions=[];let matched=0;
 for(const sample of current.samples){
  const prior=previous.samples.find(s=>s.tag===sample.tag&&s.text===sample.text);if(!prior)continue;matched++;
  assert.equal(normalize(sample.font),normalize(prior.font));assert.equal(sample.weight,prior.weight);assert.equal(sample.style,prior.style);
  assert.ok(Math.abs(sample.height-prior.height)<=1,`${current.name}/${current.width} text wrapping: ${sample.text}`);
  if(Math.abs(sample.width-prior.width)>.1||Math.abs(sample.height-prior.height)>.1)dimensions.push({tag:sample.tag,text:sample.text,before:{width:prior.width,height:prior.height},after:{width:sample.width,height:sample.height}});
 }
 comparisons.push({name:current.name,width:current.width,pageHeight:current.height,overflow:current.overflow,matchedSamples:matched,dimensionDifferences:dimensions,renderedFonts:[...new Set(current.usedFonts.flatMap(p=>p.fonts.map(f=>f.familyName)))],observedShiftValues:current.shifts});
}
assert.deepEqual(after.errors,[]);assert.deepEqual(after.external,[]);
writeFileSync(output,JSON.stringify({cases:comparisons.length,errors:after.errors,external:after.external,comparisons},null,2)+'\n');
console.log(`PASS ${comparisons.length} typography pairs: font stacks, weights, styles, page height, text wrapping and no overflow`);
