// Baseline-only reproduction. Synthetic credentials stay in memory and are never printed.
import { createHmac } from "node:crypto";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as sync from "y-protocols/sync";
const base = "http://localhost:4661";
const proc = Bun.spawn(["bun", "--no-env-file", "src/index.ts"], {
  cwd: import.meta.dir + "/..", stdout: "inherit", stderr: "inherit",
  env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", PORT: "4661", JWT_SECRET: "phase02c-local-only" },
});
try {
  for (let i=0;i<300;i++) { try { if ((await fetch(base+"/health")).ok) break; } catch {} await Bun.sleep(100); }
  const req = (path: string, token?: string, body?: unknown) => fetch(base+path, { method: body ? "POST" : "GET", headers: { "Content-Type":"application/json", ...(token ? { Authorization:`Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const signup = await req("/api/auth/signup", undefined, { name:"Expiry reproduction", email:"expiry@synthetic.test", password: crypto.randomUUID() });
  const { user } = await signup.json() as any;
  const long = signup.headers.getSetCookie()[0]!.split(";")[0]!.slice("coherence_token=".length);
  const exp = Math.floor(Date.now()/1000)+2;
  const head = Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
  const payload = Buffer.from(JSON.stringify({sub:user.id,tv:0,exp})).toString("base64url");
  const short = `${head}.${payload}.${createHmac("sha256","phase02c-local-only").update(`${head}.${payload}`).digest("base64url")}`;
  const { doc } = await (await req("/api/docs",long,{title:"Expiry reproduction",category:"note"})).json() as any;
  const ws = new WebSocket(`ws://localhost:4661/ws?doc=${doc.id}`, {headers:{Authorization:`Bearer ${short}`}} as any);
  await new Promise<void>((r,j)=> {ws.onopen=()=>r();ws.onerror=j;});
  let closed = false; ws.onclose=()=>{closed=true;};
  await Bun.sleep(Math.max(0,exp*1000-Date.now()+120));
  const draft = new Y.Doc(); draft.getMap("meta").set("title","POST_EXPIRY_REPRODUCTION");
  const e=encoding.createEncoder(); encoding.writeVarUint(e,0); sync.writeUpdate(e,Y.encodeStateAsUpdate(draft));
  if (!closed) ws.send(encoding.toUint8Array(e));
  await Bun.sleep(1000);
  const read = await (await req(`/api/docs/${doc.id}`,long)).json() as any;
  console.log(JSON.stringify({sessionExpired:Date.now()>=exp*1000, socketStillOpen:!closed, postExpiryTitle:read.doc?.title}));
  ws.close(); draft.destroy();
  const {ticket}= await (await req("/api/ws-ticket",long,{docId:doc.id})).json() as any;
  await fetch(base+"/api/auth/logout",{method:"POST",headers:{Cookie:`coherence_token=${long}`,Origin:"http://localhost:3000"}});
  const outcome=await new Promise<string>(r=>{const s=new WebSocket(`ws://localhost:4661/ws?doc=${doc.id}&ticket=${ticket}`);s.onopen=()=>{s.close();r("admitted");};s.onerror=()=>r("rejected");});
  console.log(JSON.stringify({unusedTicketAfterLogout:outcome}));
} finally { proc.kill(); await proc.exited; }

