import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { test } from "node:test";
import { DOMParser } from "@xmldom/xmldom";
import PptxGenJS from "pptxgenjs";
import ExcelJS from "exceljs";
import { strFromU8, unzipSync, zipSync, strToU8 } from "fflate";
import * as Y from "yjs";
import { buildPptx, exportPptx, parsePptx } from "../src/lib/slides/pptx";
import { getSlides, readDeck, slideFromData } from "../src/lib/slides/model";
import { exportXlsx, importXlsx, exportCsv, importCsv, plainToMap, readPlain, type PlainSheet } from "../src/lib/sheet/xlsx";
import { getSheets, makeEvaluator, parseTsv } from "../src/lib/sheet/model";

const require = createRequire(import.meta.url);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const bytes = new Uint8Array(Buffer.from(png,"base64"));
const parser = () => new DOMParser() as unknown as globalThis.DOMParser;
function packageVersion(name:string, from = require) {
  let dir=dirname(from.resolve(name));
  for (;;) {
    try { const p=JSON.parse(readFileSync(join(dir,"package.json"),"utf8")); if(p.name===name)return p.version as string; } catch { /* walk to the owning package */ }
    const parent=dirname(dir);if(parent===dir)throw new Error("Package metadata missing: "+name);dir=parent;
  }
}

test("security overrides resolve in the actual consumer paths; old minimatch majors remain compatible",()=>{
  const pptx = createRequire(require.resolve("pptxgenjs"));
  const excel = createRequire(require.resolve("exceljs"));
  const eslint = createRequire(require.resolve("eslint"));
  const estree=createRequire(require.resolve("@typescript-eslint/typescript-estree"));
  assert.equal(packageVersion("image-size",pptx),"2.0.3");
  assert.equal(packageVersion("uuid",excel),"11.1.1");
  assert.equal(packageVersion("unzipper",excel),"0.12.5");
  assert.equal(packageVersion("cross-spawn",eslint),"7.1.2");
  assert.equal(packageVersion("minimatch",estree),"11.0.12");
  for(const [name,version]of Object.entries({zod:"4.6.6",ws:"8.23.0","typescript-eslint":"8.74.0"})) assert.equal(packageVersion(name),version);
  const glob=createRequire(require.resolve("glob"));
  assert.match(packageVersion("minimatch",glob),/^3\./,"glob 7 retains its supported callable minimatch API");
});

test("the patched unzipper still supports ExcelJS's Node stream reader", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Inventory").addRows([["Item", "Count"], ["Coherence", 2]]);
  const files = unzipSync(new Uint8Array(await workbook.xlsx.writeBuffer()));
  // ExcelJS's stream reader expects workbook metadata before worksheets.
  const sheetPrefix = "xl/worksheets/";
  const ordered = Object.fromEntries(Object.entries(files).sort(([first], [second]) =>
    Number(first.startsWith(sheetPrefix)) - Number(second.startsWith(sheetPrefix))));
  const archive = zipSync(ordered);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([Buffer.from(archive)]), {
    worksheets: "emit", sharedStrings: "cache",
  });
  const rows = [];
  for await (const sheet of reader) {
    for await (const row of sheet) rows.push([row.getCell(1).value, row.getCell(2).value]);
  }
  assert.deepEqual(rows, [["Item", "Count"], ["Coherence", 2]]);
});

test("patched UUID preserves ExcelJS v4 usage and rejects undersized v3/v5 output buffers",async()=>{
  const uuid=require("uuid") as typeof import("uuid");
  assert.match(uuid.v4(),/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  for(const fn of [uuid.v3,uuid.v5]) assert.throws(()=>fn("bounded-fixture",uuid.v3.DNS,new Uint8Array(4)),RangeError);
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet("Conditional");
  ws.getCell("A1").value=1;ws.getCell("A2").value=2;
  ws.addConditionalFormatting({ref:"A1:A2",rules:[{type:"iconSet",iconSet:"3Stars",priority:1,cfvo:[{type:"percent",value:0},{type:"percent",value:50},{type:"percent",value:100}]}]});
  const files=unzipSync(new Uint8Array(await wb.xlsx.writeBuffer()));
  assert.match(strFromU8(files["xl/worksheets/sheet1.xml"]),/x14:id|x14:cfRule/);
});

test("patched image-size accepts PNG and fails bounded invalid/truncated headers in an isolated worker",async()=>{
  const inputs=[Array.from(bytes),[1,2,3,4],Array.from(bytes.slice(0,8)),Array.from(Buffer.from("GIF89a"))];
  const worker=new Worker(`const {parentPort,workerData}=require('node:worker_threads');const {imageSize}=require(workerData.module);parentPort.postMessage(workerData.inputs.map(input=>{try{return {size:imageSize(Uint8Array.from(input))};}catch(e){return {error:e.name};}}));`,{eval:true,workerData:{module:require.resolve("image-size"),inputs},resourceLimits:{maxOldGenerationSizeMb:64}});
  try {
    const results=await new Promise<{size?:{width:number;height:number};error?:string}[]>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("image parser exceeded bounded fixture deadline")),2500);
      worker.once("message",result=>{clearTimeout(timer);resolve(result);});worker.once("error",error=>{clearTimeout(timer);reject(error);});
    });
    assert.equal(results[0].size?.width,1);assert.equal(results[0].size?.height,1);
    assert.ok(results.slice(1).every(result=>result.error));
  } finally {await worker.terminate();}
});

test("supported PPTX text, shapes, images and relationships round-trip without parser network access",async()=>{
  const doc=new Y.Doc();getSlides(doc).push([
    slideFromData({id:"slide-a",bg:"#223344",elements:[{type:"text",text:"Dependency fixture",bold:true},{type:"rect",fill:"#112233"},{type:"image",src:"data:image/png;base64,"+png}]}),
    slideFromData({id:"slide-b",elements:[]}),
  ]);
  const deck=readDeck(doc), pptx=new PptxGenJS();buildPptx(pptx,deck,"Dependency fixture");
  const result=new Uint8Array(await pptx.write({outputType:"nodebuffer"}) as Buffer), files=unzipSync(result);
  assert.ok(files["[Content_Types].xml"]&&files["ppt/presentation.xml"]);
  assert.equal(Object.keys(files).filter(name=>/^ppt\/slides\/slide\d+\.xml$/.test(name)).length,2);
  assert.match(strFromU8(files["ppt/slides/slide1.xml"]),/Dependency fixture/);
  assert.match(strFromU8(files["ppt/slides/_rels/slide1.xml.rels"]),/relationships\/image/);
  assert.ok(Object.keys(files).some(name=>name.startsWith("ppt/media/")));
  const before=globalThis.fetch;let network=0;
  globalThis.fetch=async()=>{network++;throw new Error("parser network forbidden");};
  try { const back=parsePptx(result,parser());assert.equal(back.slides.length,2);assert.ok(back.slides[0].elements.some(e=>e.text==="Dependency fixture"));assert.ok(back.slides[0].elements.some(e=>e.type==="image"));assert.equal(network,0); }
  finally {globalThis.fetch=before;doc.destroy();}
});

test("presentation export fetches only the authorized media callback and safely omits a failed image",async()=>{
  const doc=new Y.Doc();getSlides(doc).push([slideFromData({elements:[{type:"image",src:"/api/media/authorized-fixture"},{type:"image",src:"/api/media/invalid-fixture"}]})]);
  const requested:string[]=[];
  const out=await exportPptx("Authorized media fixture",readDeck(doc),async src=>{requested.push(src);return src.endsWith("authorized-fixture")?bytes:new Uint8Array([1,2,3]);});
  assert.deepEqual(requested,["/api/media/authorized-fixture","/api/media/invalid-fixture"]);
  assert.equal(out.warnings.length,1);
  assert.equal(parsePptx(new Uint8Array(await out.blob.arrayBuffer()),parser()).slides[0].elements.filter(e=>e.type==="image").length,1);
  doc.destroy();
});

test("invalid, truncated and unsupported presentation files fail without changing a populated deck",async()=>{
  const doc=new Y.Doc();getSlides(doc).push([slideFromData({id:"retained",elements:[{type:"text",text:"Retained"}]})]);
  const before=Y.encodeStateAsUpdate(doc);
  for(const input of [new Uint8Array([1,2,3]),bytes,zipSync({"unrelated.txt":strToU8("fixture")}).slice(0,12),zipSync({"unrelated.txt":strToU8("fixture")})]) assert.throws(()=>parsePptx(input,parser()));
  assert.deepEqual(Y.encodeStateAsUpdate(doc),before);doc.destroy();
});

test("PPTX import preserves its existing 1.5 MB embedded-image limit",async()=>{
  const doc=new Y.Doc();getSlides(doc).push([slideFromData({elements:[{type:"image",src:"data:image/png;base64,"+png}]})]);
  const pptx=new PptxGenJS();buildPptx(pptx,readDeck(doc),"Bounded image limit");
  const files=unzipSync(new Uint8Array(await pptx.write({outputType:"nodebuffer"}) as Buffer));
  const image=Object.keys(files).find(name=>name.startsWith("ppt/media/")&&name.endsWith(".png"));assert.ok(image);
  const oversized=new Uint8Array(1_500_001);oversized.set(bytes);files[image]=oversized;
  const imported=parsePptx(zipSync(files),parser());
  assert.equal(imported.slides[0].elements.filter(e=>e.type==="image").length,0);
  assert.ok(imported.warnings.some(warning=>warning.includes("larger than 1.5 MB")));
  doc.destroy();
});

test("XLSX/CSV retain sheets, values, formulas and styles when imported into a populated workbook",async()=>{
  const doc=new Y.Doc();getSheets(doc).push([plainToMap({name:"Existing",nrows:20,ncols:8,cells:{A1:"Keep me"},fmt:{},cols:{}},"Existing")]);
  const incoming:PlainSheet[]=[{name:"Budget",nrows:20,ncols:8,cells:{A1:"Item",A2:"Tea",B2:"4.5",B3:"=B2*2"},fmt:{A1:{b:1},B2:{nf:"usd"}},cols:{0:140}},{name:"Second",nrows:20,ncols:8,cells:{A1:"Second sheet"},fmt:{},cols:{}}];
  const source=new Y.Doc();incoming.forEach(s=>getSheets(source).push([plainToMap(s,s.name)]));
  const blob=await exportXlsx(readPlain(source),makeEvaluator(source));
  const imported=await importXlsx(new Uint8Array(await blob.arrayBuffer()));
  for(const sheet of imported.sheets)getSheets(doc).push([plainToMap(sheet,sheet.name)]);
  assert.deepEqual(readPlain(doc).map(s=>s.name),["Existing","Budget","Second"]);
  const budget=readPlain(doc)[1];assert.equal(readPlain(doc)[0].cells.A1,"Keep me");assert.equal(budget.cells.B3,"=B2*2");assert.equal(budget.fmt.A1.b,1);assert.equal(budget.fmt.B2.nf,"usd");assert.equal(makeEvaluator(doc).value("Budget",1,2),9);
  const csv=exportCsv(budget,makeEvaluator(doc));assert.ok(csv.includes("Tea,$4.50"));
  const parsed=importCsv('name,qty\n"a,b",2',"CSV",parseTsv);assert.equal(parsed.cells.A2,"a,b");assert.equal(parsed.cells.B2,"2");
  source.destroy();doc.destroy();
});

test("malformed XLSX fails safely; external hyperlink metadata never initiates a request",async()=>{
  const before=globalThis.fetch;let requests=0;globalThis.fetch=async()=>{requests++;throw new Error("parser network forbidden");};
  try {
    for(const data of [new Uint8Array([1,2,3]),bytes,zipSync({"unrelated.txt":strToU8("fixture")})])await assert.rejects(()=>importXlsx(data));
    const wb=new ExcelJS.Workbook();const ws=wb.addWorksheet("Links");ws.getCell("A1").value={text:"Display only",hyperlink:"https://synthetic.invalid/do-not-fetch"};
    const data=new Uint8Array(await wb.xlsx.writeBuffer());await assert.rejects(()=>importXlsx(data.slice(0,32)));
    assert.equal((await importXlsx(data)).sheets[0].cells.A1,"Display only");assert.equal(requests,0);
  } finally {globalThis.fetch=before;}
});

test("patched lint packages preserve benign spawn, small Zod bounds and literal glob matching",()=>{
  const spawn=require("cross-spawn") as {sync:typeof import("node:child_process").spawnSync};
  const child=spawn.sync(process.execPath,["-e","process.stdout.write('bounded fixture')"],{encoding:"utf8",timeout:2500});assert.equal(child.status,0);assert.equal(child.stdout,"bounded fixture");
  const {z}=require("zod") as typeof import("zod");assert.equal(z.array(z.number()).max(2).safeParse([1,2,3]).success,false);
  const estree=createRequire(require.resolve("@typescript-eslint/typescript-estree"));const {escape,minimatch}=estree("minimatch") as {escape(pattern:string):string;minimatch(path:string,pattern:string):boolean};
  for(const literal of ["!fixture.txt","#fixture.txt","plain.txt"]) {assert.equal(minimatch(literal,escape(literal)),true);assert.equal(minimatch("different.txt",escape(literal)),false);}
});
