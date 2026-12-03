/** Fresh-output build with an actual HTTP(S) denying proxy and inherited Node socket guard.
 * Native clients must honor proxy settings: evidence records this scope, not OS-wide isolation.
 * Dependency installation happens beforehand, outside this build boundary.
 */
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),client=resolve(process.argv[2]||''),out=resolve(process.argv[3]||''),mode=process.argv[4]||'deny';
const packageManager=process.argv[5]||'bun';
const npmCli=process.env.NPM_CLI_PATH||join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
if(!['bun','npm'].includes(packageManager)||(packageManager==='npm'&&!existsSync(npmCli)))throw Error('Select bun or npm; set NPM_CLI_PATH if npm is installed separately from Node');
if(!client.startsWith(root+sep)||client===join(root,'client')||!out.startsWith(join(root,'.cache')+sep)||!['deny','fonts'].includes(mode))throw Error('Use an isolated client and ignored output directory inside this repository');
for(const file of ['.env','.env.local','.env.production','.env.production.local','.env.development','.env.development.local'])if(existsSync(join(client,file)))throw Error('Developer dotenv refused: '+file);
if(existsSync(join(client,'.next')))throw Error('Fresh generated output required; archive the prior owned .next first');
mkdirSync(out,{recursive:true});const requests=[],sockets=new Set();
const proxy=createServer((req,res)=>{requests.push({method:req.method,target:req.url,denied:true});res.writeHead(403);res.end('Build egress denied');});
proxy.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
proxy.on('connect',(req,socket,head)=>{
 const allowed=mode==='fonts'&&/^(fonts\.googleapis\.com|fonts\.gstatic\.com):443$/.test(req.url||'');requests.push({method:'CONNECT',target:req.url,denied:!allowed});
 if(!allowed){socket.end('HTTP/1.1 403 Build egress denied\r\nConnection: close\r\n\r\n');return;}
 const [host,port]=req.url.split(':');const upstream=connect(Number(port),host,()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket);});
 sockets.add(upstream);upstream.on('close',()=>sockets.delete(upstream));upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
});
await new Promise(r=>proxy.listen(0,'127.0.0.1',r));const proxyUrl='http://127.0.0.1:'+proxy.address().port;
const env={...process.env,NODE_ENV:'production',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_API_URL:'',API_PROXY_TARGET:'http://localhost:4651',NEXT_PUBLIC_WS_URL:'ws://localhost:4651/ws',HTTP_PROXY:proxyUrl,HTTPS_PROXY:proxyUrl,ALL_PROXY:proxyUrl,NO_PROXY:'localhost,127.0.0.1,::1',http_proxy:proxyUrl,https_proxy:proxyUrl,all_proxy:proxyUrl,no_proxy:'localhost,127.0.0.1,::1'};
if(mode==='deny'){env.NODE_OPTIONS=`--require=${join(root,'scripts/build-network-guard.cjs')}`;env.FONT_BUILD_GUARD_LOG=join(out,'guard.jsonl');}
const started=performance.now(),child=spawn(packageManager==='npm'?process.execPath:'bun',packageManager==='npm'?[npmCli,'run','build']:['run','build'],{cwd:client,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='',timedOut=false;
child.stdout.on('data',b=>{log+=b;});child.stderr.on('data',b=>{log+=b;});
const timer=setTimeout(()=>{timedOut=true;if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});else child.kill();},300000);
let exit;try{exit=await new Promise((r,j)=>{child.once('close',r);child.once('error',j);});}finally{clearTimeout(timer);for(const socket of sockets)socket.destroy();await new Promise(r=>proxy.close(r));}
writeFileSync(join(out,'build.txt'),log);
const files=[];function walk(directory){if(!existsSync(directory))return;for(const entry of readdirSync(directory,{withFileTypes:true})){const p=join(directory,entry.name);if(entry.isDirectory())walk(p);else files.push({path:p.slice(client.length+1).replaceAll('\\','/'),bytes:statSync(p).size,sha256:createHash('sha256').update(readFileSync(p)).digest('hex')});}}
walk(join(client,'.next/static'));const fonts=files.filter(f=>/\.(?:woff2?|ttf|otf)$/.test(f.path));
let routes=[];try{routes=Object.keys(JSON.parse(readFileSync(join(client,'.next/prerender-manifest.json'))).routes);}catch{}
const summary={mode,packageManager,scope:mode==='fonts'?'Control proxy permits only official Google font hosts.':'HTTP(S) proxy rejects all external CONNECT/HTTP; Node socket/DNS guard inherited by child processes. Native non-proxy transports are not OS-filtered.',client,seconds:(performance.now()-started)/1000,exit,timedOut,requests,fonts,fontBytes:fonts.reduce((n,f)=>n+f.bytes,0),jsBytes:files.filter(f=>f.path.endsWith('.js')).reduce((n,f)=>n+f.bytes,0),cssBytes:files.filter(f=>f.path.endsWith('.css')).reduce((n,f)=>n+f.bytes,0),routes};
writeFileSync(join(out,'build.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({mode,exit,seconds:summary.seconds,fonts:fonts.length,fontBytes:summary.fontBytes,requests:requests.length,timedOut}));process.exitCode=exit===0&&!timedOut?0:1;
